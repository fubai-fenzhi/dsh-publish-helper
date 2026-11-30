import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { npmPack } from './npm-pack.mjs';
import { evaluateSnapshotDiff } from './package-diff.mjs';
import { loadOrCreateSnapshot } from './package-snapshot.mjs';
import { preflightPackage } from './preflight.mjs';
import { tarballSnapshot } from './tarball.mjs';
import { runPackageTests } from './test-runner.mjs';

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';

/**
 * package.json surfaces a patch release is not allowed to change (fast pre-check before the
 * tarball comparison; the tarball diff is the authoritative evidence).
 */
export const MANIFEST_FIELDS = [
  'type',
  'main',
  'module',
  'exports',
  'bin',
  'engines',
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundleDependencies',
  'publishConfig',
  'dsh',
  'sideEffects',
];

/**
 * Fields the npm registry does not store in the published manifest, so they cannot be
 * compared against a published baseline. They are caught by the tarball comparison instead
 * (a `files` change shows up as added/removed entries) and reported here for honesty.
 */
export const UNVERIFIABLE_FIELDS = ['files', 'scripts'];

export function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** Only an exact patch step is covered: same major.minor, patch + 1, no skipped numbers. */
export function isExactPatchBump(from, to) {
  const base = parseVersion(from);
  const next = parseVersion(to);
  if (!base || !next) return false;
  return next.major === base.major
    && next.minor === base.minor
    && next.patch === base.patch + 1;
}

function canonical(value) {
  if (Array.isArray(value)) {
    const items = value.map(canonical);
    return items.every((item) => typeof item === 'string') ? [...items].sort() : items;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
    return out;
  }
  return value;
}

export function sameValue(left, right) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

/** Registry-manifest drift (deps/bin/exports/config...); `files`/`scripts` are not stored there. */
export function manifestDrift(published, local) {
  const drift = [];
  for (const field of MANIFEST_FIELDS) {
    const left = published?.[field] ?? null;
    const right = local?.[field] ?? null;
    if (!sameValue(left, right)) drift.push(field);
  }
  return drift;
}

export async function fetchPublishedManifest({ name, registry = DEFAULT_REGISTRY, fetchImpl = fetch } = {}) {
  if (!name) throw new Error('package name is required for patch pre-authorization');
  const base = String(registry).replace(/\/+$/, '');
  const url = `${base}/${encodeURIComponent(name)}/latest`;
  let response;
  try {
    response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  } catch (error) {
    throw new Error(`registry unreachable (${url}): ${String(error)}`);
  }
  if (response.status === 404) {
    throw new Error(`no published version of ${name} on ${base}; the first publish always needs an approval`);
  }
  if (!response.ok) throw new Error(`registry returned HTTP ${response.status} for ${url}`);
  const manifest = await response.json();
  if (!manifest?.version) throw new Error(`registry manifest for ${name} has no version`);
  return manifest;
}

function failedLines(report) {
  return (report?.checks ?? [])
    .filter((check) => !check.ok)
    .map((check) => `${check.id}: ${check.detail}`)
    .join('; ');
}

/**
 * Patch pre-authorization, evidence-based (spec v2):
 *  1) exact patch step over the published latest (no skipped numbers),
 *  2) registry manifest surfaces unchanged (deps/bin/exports/config...),
 *  3) preflight re-run here (never trusts a caller receipt),
 *  4) tarball diff against the published snapshot: only `package.json` (version field) and
 *     root README* / CHANGELOG* may change,
 *  5) the package's own `npm test` runs here and must exit 0; no test script => not eligible.
 * Everything is recorded in the receipt and written to the publish log by the caller.
 */
export async function assertPatchPreauthorized({
  name,
  version,
  dir,
  reason,
  registry,
  fetchImpl = fetch,
  preflight = preflightPackage,
  pack = npmPack,
  runTests = runPackageTests,
  snapshots,
} = {}) {
  if (!dir) throw new Error('patch pre-authorization needs the package directory');
  if (!String(reason ?? '').trim()) {
    throw new Error('patch pre-authorization needs a reason (e.g. "README 文档补丁"); it goes into the audit trail');
  }

  const manifestFile = join(String(dir), 'package.json');
  const raw = readFileSync(manifestFile);
  const local = JSON.parse(raw.toString('utf8'));
  const label = `${name ?? local.name}@${version}`;

  const report = preflight(String(dir));
  if (!report?.ok) {
    throw new Error(`patch pre-authorization refused for ${label}: preflight failed (${failedLines(report)})`);
  }

  const published = await fetchPublishedManifest({ name: name ?? local.name, registry, fetchImpl });
  const latest = published.version;

  if (!isExactPatchBump(latest, version)) {
    throw new Error(
      `patch pre-authorization refused for ${label}: published latest is ${latest}, `
        + 'only an exact patch bump (same major.minor, patch + 1, no skipped numbers) is covered',
    );
  }

  const drift = manifestDrift(published, local);
  if (drift.length > 0) {
    throw new Error(
      `patch pre-authorization refused for ${label}: package.json changed vs ${latest} in ${drift.join(', ')}. `
        + 'Dependency, entry, files, config or runtime changes need an approved release request',
    );
  }

  const baseline = await loadOrCreateSnapshot({ pkg: name ?? local.name, version: latest, dir: snapshots, pack });
  const next = tarballSnapshot(await pack({ spec: String(dir), cwd: String(dir) }));
  const evidence = evaluateSnapshotDiff({ baseline, next });
  if (evidence.violations.length > 0) {
    throw new Error(
      `patch pre-authorization refused for ${label}: change scope violation(s): ${evidence.violations.join(', ')}. `
        + 'Only the package.json version field and root README*/CHANGELOG* may change in a patch release',
    );
  }

  const tests = await runTests({ dir: String(dir) });
  if (!tests.ran) {
    throw new Error(
      `patch pre-authorization refused for ${label}: ${tests.reason}. `
        + '"tests are green" cannot be machine-checked, so this release needs a release request',
    );
  }
  if (tests.exitCode !== 0) {
    throw new Error(
      `patch pre-authorization refused for ${label}: npm test exited ${tests.exitCode}${tests.tail ? ` (${tests.tail})` : ''}`,
    );
  }

  const changedFiles = [...evidence.allowed].sort();
  if (evidence.versionChanged) changedFiles.push('package.json(version)');

  return {
    authorization: 'patch-preauth',
    from: latest,
    to: version,
    bump: 'patch',
    reason: String(reason).trim(),
    declared: 'no config-default, permission or data-format change',
    preflight: 'PASS',
    changedFiles,
    snapshot: {
      baseline: baseline.cached ? 'cached' : 'bootstrapped from registry tarball',
      entries: Object.keys(next.files ?? {}).length,
    },
    tests: {
      script: tests.script,
      exitCode: 0,
      tail: tests.tail,
      durationMs: tests.durationMs ?? null,
    },
    manifestFields: MANIFEST_FIELDS,
    unverifiedFields: UNVERIFIABLE_FIELDS,
    packageJsonSha256: createHash('sha256').update(raw).digest('hex'),
  };
}
