import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  assertPatchPreauthorized,
  fetchPublishedManifest,
  isExactPatchBump,
  manifestDrift,
  parseVersion,
} from '../lib/patch-preauth.mjs';
import { evaluateSnapshotDiff } from '../lib/package-diff.mjs';
import { tarballFileMap } from '../lib/tarball.mjs';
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

function fakeRegistry(manifest, status = 200) {
  return async (url) => ({ ok: status === 200, status, url, json: async () => manifest });
}

const testsPass = async () => ({ ran: true, exitCode: 0, tail: 'pass 12', script: 'node --test', durationMs: 5 });

function packStub({ baseline, next }) {
  return async ({ spec }) => (String(spec).includes('@') ? baseline : next);
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-preauth-'));
  const snapshots = join(dir, 'snapshots');
  const pkgDir = join(dir, 'pkg');
  return { dir, snapshots, pkgDir };
}

function writePackage(pkgDir, pkg) {
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

const baseTarball = makeTarball(BASE_FILES);
const patchFiles = {
  ...BASE_FILES,
  'package.json': `${JSON.stringify({ ...PUBLISHED, version: '1.2.4' }, null, 2)}\n`,
  'README.md': '# demo 1.2.4\n',
};
const patchTarball = makeTarball(patchFiles);

test('parseVersion accepts plain and prerelease versions', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 });
  assert.deepEqual(parseVersion('1.2.4-beta.1'), { major: 1, minor: 2, patch: 4 });
  assert.equal(parseVersion('1.2'), null);
});

test('isExactPatchBump only accepts the next patch number', () => {
  assert.equal(isExactPatchBump('1.2.3', '1.2.4'), true);
  assert.equal(isExactPatchBump('0.23.6', '0.23.7'), true);
  assert.equal(isExactPatchBump('1.2.3', '1.3.0'), false);
  assert.equal(isExactPatchBump('1.2.3', '2.0.0'), false);
  assert.equal(isExactPatchBump('1.2.3', '1.2.5'), false);
  assert.equal(isExactPatchBump('1.2.3', '1.2.3'), false);
});

test('manifestDrift ignores registry-stripped fields but catches real changes', () => {
  assert.deepEqual(manifestDrift(PUBLISHED, { ...PUBLISHED, version: '9.9.9' }), []);
  assert.deepEqual(manifestDrift(PUBLISHED, { ...PUBLISHED, dependencies: { left: '1.0.0' } }), ['dependencies']);
  assert.deepEqual(manifestDrift(PUBLISHED, { ...PUBLISHED, bin: { demo: 'bin/demo.mjs' } }), ['bin']);
  // files/scripts are not part of the registry manifest; the tarball diff covers them instead
  assert.deepEqual(manifestDrift(PUBLISHED, { ...PUBLISHED, files: ['dist'], scripts: { test: 'x' } }), []);
});

test('tarball reader strips the package/ prefix and hashes each file', () => {
  const files = tarballFileMap(baseTarball);
  assert.deepEqual(Object.keys(files).sort(), ['README.md', 'index.js', 'package.json']);
  assert.match(files['index.js'], /^[0-9a-f]{64}$/);
});

test('evaluateSnapshotDiff allows version + README only', () => {
  const result = evaluateSnapshotDiff({
    baseline: { files: tarballFileMap(baseTarball), packageJson: PUBLISHED },
    next: { files: tarballFileMap(patchTarball), packageJson: { ...PUBLISHED, version: '1.2.4' } },
  });
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.allowed, ['README.md']);
  assert.equal(result.versionChanged, true);
});

test('evaluateSnapshotDiff flags source changes and manifest field changes', () => {
  const sourceChange = makeTarball({ ...patchFiles, 'lib/new.mjs': 'export const x = 1;\n' });
  const first = evaluateSnapshotDiff({
    baseline: { files: tarballFileMap(baseTarball), packageJson: PUBLISHED },
    next: { files: tarballFileMap(sourceChange), packageJson: { ...PUBLISHED, version: '1.2.4' } },
  });
  assert.deepEqual(first.violations, ['lib/new.mjs']);

  const fieldChange = makeTarball({
    ...patchFiles,
    'package.json': `${JSON.stringify({ ...PUBLISHED, version: '1.2.4', description: 'changed' }, null, 2)}\n`,
  });
  const second = evaluateSnapshotDiff({
    baseline: { files: tarballFileMap(baseTarball), packageJson: PUBLISHED },
    next: {
      files: tarballFileMap(fieldChange),
      packageJson: { ...PUBLISHED, version: '1.2.4', description: 'changed' },
    },
  });
  assert.deepEqual(second.violations, ['package.json(description)']);
});

test('fetchPublishedManifest explains a missing baseline', async () => {
  await assert.rejects(
    () => fetchPublishedManifest({ name: 'dsh-missing', fetchImpl: fakeRegistry({}, 404) }),
    /no published version/,
  );
});

test('assertPatchPreauthorized allows version + README with passing tests', async () => {
  const box = sandbox();
  writePackage(box.pkgDir, { ...PUBLISHED, version: '1.2.4' });
  const receipt = await assertPatchPreauthorized({
    name: 'dsh-demo',
    version: '1.2.4',
    dir: box.pkgDir,
    reason: 'README doc patch',
    snapshots: box.snapshots,
    fetchImpl: fakeRegistry(PUBLISHED),
    preflight: PASS,
    pack: packStub({ baseline: baseTarball, next: patchTarball }),
    runTests: testsPass,
  });
  assert.equal(receipt.authorization, 'patch-preauth');
  assert.equal(receipt.from, '1.2.3');
  assert.equal(receipt.to, '1.2.4');
  assert.deepEqual(receipt.changedFiles, ['README.md', 'package.json(version)']);
  assert.equal(receipt.tests.exitCode, 0);
  assert.equal(receipt.snapshot.baseline, 'bootstrapped from registry tarball');
  assert.ok(existsSync(join(box.snapshots, 'dsh-demo@1.2.3.json')));
});

test('assertPatchPreauthorized refuses a source file change', async () => {
  const box = sandbox();
  writePackage(box.pkgDir, { ...PUBLISHED, version: '1.2.4' });
  await assert.rejects(
    () => assertPatchPreauthorized({
      name: 'dsh-demo',
      version: '1.2.4',
      dir: box.pkgDir,
      reason: 'docs',
      snapshots: box.snapshots,
      fetchImpl: fakeRegistry(PUBLISHED),
      preflight: PASS,
      pack: packStub({
        baseline: baseTarball,
        next: makeTarball({ ...patchFiles, 'index.js': 'export const one = 2;\n' }),
      }),
      runTests: testsPass,
    }),
    /change scope violation\(s\): index\.js/,
  );
});

test('assertPatchPreauthorized refuses when tests fail or are missing', async () => {
  const box = sandbox();
  writePackage(box.pkgDir, { ...PUBLISHED, version: '1.2.4' });
  const base = {
    name: 'dsh-demo',
    version: '1.2.4',
    dir: box.pkgDir,
    reason: 'docs',
    snapshots: box.snapshots,
    fetchImpl: fakeRegistry(PUBLISHED),
    preflight: PASS,
    pack: packStub({ baseline: baseTarball, next: patchTarball }),
  };
  await assert.rejects(
    () => assertPatchPreauthorized({
      ...base,
      runTests: async () => ({ ran: true, exitCode: 1, tail: '1 failing', script: 'node --test' }),
    }),
    /npm test exited 1/,
  );
  await assert.rejects(
    () => assertPatchPreauthorized({
      ...base,
      runTests: async () => ({ ran: false, exitCode: null, tail: '', reason: 'package.json has no scripts.test' }),
    }),
    /no scripts\.test/,
  );
});

test('assertPatchPreauthorized refuses without a reason or preflight', async () => {
  const box = sandbox();
  writePackage(box.pkgDir, { ...PUBLISHED, version: '1.2.4' });
  const base = {
    name: 'dsh-demo',
    version: '1.2.4',
    dir: box.pkgDir,
    snapshots: box.snapshots,
    fetchImpl: fakeRegistry(PUBLISHED),
    pack: packStub({ baseline: baseTarball, next: patchTarball }),
    runTests: testsPass,
  };
  await assert.rejects(() => assertPatchPreauthorized({ ...base, preflight: PASS }), /needs a reason/);
  await assert.rejects(
    () => assertPatchPreauthorized({
      ...base,
      reason: 'docs',
      preflight: () => ({ ok: false, checks: [{ id: 'readme', ok: false, detail: 'missing' }] }),
    }),
    /preflight failed \(readme/,
  );
});
