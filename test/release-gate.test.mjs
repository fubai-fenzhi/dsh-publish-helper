import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { assertReleaseAllowed, authorizationLine } from '../lib/release-gate.mjs';
import { makeTarball, PASS } from './helpers/tarball-fixture.mjs';

const PUBLISHED = {
  name: 'dsh-demo',
  version: '1.2.3',
  description: 'demo',
  type: 'module',
  main: 'index.js',
  files: ['index.js', 'README.md'],
  engines: { node: '>=18' },
};

const BASE_FILES = {
  'package.json': `${JSON.stringify(PUBLISHED, null, 2)}\n`,
  'README.md': '# demo 1.2.3\n',
  'index.js': 'export const one = 1;\n',
};
const baseTarball = makeTarball(BASE_FILES);
const nextTarball = makeTarball({
  ...BASE_FILES,
  'package.json': `${JSON.stringify({ ...PUBLISHED, version: '1.2.4' }, null, 2)}\n`,
});

const preflightPass = PASS;
const preflightFail = () => ({ ok: false, checks: [{ id: 'license', ok: false, detail: 'missing LICENSE' }] });
const testsPass = async () => ({ ran: true, exitCode: 0, tail: 'pass 12', script: 'node --test', durationMs: 5 });

function packStub() {
  return async ({ spec }) => (String(spec).includes('@') ? baseTarball : nextTarball);
}

function packageDir(version, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-gate-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ ...PUBLISHED, version, ...extra }, null, 2)}\n`,
    'utf8',
  );
  return dir;
}

function patchKit() {
  return {
    snapshots: mkdtempSync(join(tmpdir(), 'release-gate-snap-')),
    pack: packStub(),
    runTests: testsPass,
    preflight: preflightPass,
  };
}

function routedFetch({ releases = [], manifest = PUBLISHED, registryDown = false } = {}) {
  return async (url) => {
    const href = String(url);
    if (href.endsWith('/api/state')) {
      return { ok: true, status: 200, json: async () => ({ releases }) };
    }
    if (href.endsWith('/latest')) {
      if (registryDown) throw new Error('ECONNREFUSED');
      return { ok: true, status: 200, json: async () => manifest };
    }
    throw new Error(`unexpected fetch ${href}`);
  };
}

test('an approved workbench request wins and keeps its id', async () => {
  const result = await assertReleaseAllowed({
    pkg: 'dsh-demo',
    version: '1.2.4',
    dir: packageDir('1.2.4'),
    fetchImpl: routedFetch({
      releases: [{ id: 7, pkg: 'dsh-demo', version: '1.2.4', status: 'approved' }],
    }),
  });
  assert.equal(result.authorization, 'approved');
  assert.equal(result.id, 7);
  assert.match(authorizationLine(result), /approved release request #7/);
});

test('patch pre-authorization covers an exact patch when nothing is approved', async () => {
  const result = await assertReleaseAllowed({
    pkg: 'dsh-demo',
    version: '1.2.4',
    dir: packageDir('1.2.4'),
    patchAuthorized: true,
    patchReason: 'README doc patch',
    ...patchKit(),
    fetchImpl: routedFetch(),
  });
  assert.equal(result.authorization, 'patch-preauth');
  assert.equal(result.receipt.from, '1.2.3');
  assert.deepEqual(result.receipt.changedFiles, ['package.json(version)']);
  assert.match(authorizationLine(result), /patch-preauth \(1\.2\.3 -> 1\.2\.4; README doc patch/);
});

test('patch pre-authorization needs a reason', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4'),
      patchAuthorized: true,
      ...patchKit(),
      fetchImpl: routedFetch(),
    }),
    /needs a reason/,
  );
});

test('patch pre-authorization refuses when preflight fails', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4'),
      patchAuthorized: true,
      patchReason: 'docs',
      ...patchKit(),
      preflight: preflightFail,
      fetchImpl: routedFetch(),
    }),
    /preflight failed \(license/,
  );
});

test('patch pre-authorization refuses failing tests', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4'),
      patchAuthorized: true,
      patchReason: 'docs',
      ...patchKit(),
      runTests: async () => ({ ran: true, exitCode: 2, tail: '2 failing', script: 'node --test' }),
      fetchImpl: routedFetch(),
    }),
    /npm test exited 2/,
  );
});

test('patch pre-authorization refuses a minor bump and says what to do', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.3.0',
      dir: packageDir('1.3.0'),
      patchAuthorized: true,
      patchReason: 'docs',
      ...patchKit(),
      fetchImpl: routedFetch(),
    }),
    (error) => /patch pre-authorization refused/.test(error.message)
      && /patchAuthorized=true/.test(error.message),
  );
});

test('patch pre-authorization refuses a manifest change', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4', { dependencies: { left: '^1.0.0' } }),
      patchAuthorized: true,
      patchReason: 'docs',
      ...patchKit(),
      fetchImpl: routedFetch(),
    }),
    /dependencies/,
  );
});

test('without approval, patch flag or exception the gate blocks', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4'),
      fetchImpl: routedFetch(),
    }),
    /no approved release request/,
  );
});

test('allowUnapproved works only with a reason', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4'),
      allowUnapproved: true,
      fetchImpl: routedFetch(),
    }),
    /requires unapprovedReason/,
  );

  const result = await assertReleaseAllowed({
    pkg: 'dsh-demo',
    version: '1.2.4',
    dir: packageDir('1.2.4'),
    allowUnapproved: true,
    unapprovedReason: '紧急修复：发布门尚未装新版本',
    fetchImpl: routedFetch(),
  });
  assert.equal(result.authorization, 'allowUnapproved');
  assert.equal(result.exceptionReason, '紧急修复：发布门尚未装新版本');
  assert.match(authorizationLine(result), /allowUnapproved \(exception: 紧急修复/);
});

test('an unreachable registry does not silently pass the patch path', async () => {
  await assert.rejects(
    () => assertReleaseAllowed({
      pkg: 'dsh-demo',
      version: '1.2.4',
      dir: packageDir('1.2.4'),
      patchAuthorized: true,
      patchReason: 'docs',
      ...patchKit(),
      fetchImpl: routedFetch({ registryDown: true }),
    }),
    /registry unreachable/,
  );
});
