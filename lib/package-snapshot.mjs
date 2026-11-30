import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { npmPack } from './npm-pack.mjs';
import { tarballSnapshot } from './tarball.mjs';

/** Where the gate keeps the tarball baseline of each package's latest public version. */
export function snapshotsDir(home = homedir()) {
  return join(home, '.dsh', 'publish-helper', 'snapshots');
}

export function snapshotFile(pkg, version, dir = snapshotsDir()) {
  const safe = String(pkg).replace(/[\\/:*?"<>|]/g, '__');
  return join(dir, `${safe}@${version}.json`);
}

export function readSnapshot({ pkg, version, dir = snapshotsDir() } = {}) {
  const file = snapshotFile(pkg, version, dir);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data?.files || !data?.packageJson) return null;
    return data;
  } catch {
    return null;
  }
}

export function writeSnapshot({ pkg, version, files, packageJson, source = 'npm-pack', dir = snapshotsDir(), now = new Date() } = {}) {
  mkdirSync(dir, { recursive: true });
  const record = { pkg, version, source, takenAt: now.toISOString(), files, packageJson };
  writeFileSync(snapshotFile(pkg, version, dir), `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

/**
 * Baseline for pkg@version: the stored snapshot when present, otherwise `npm pack` the
 * published version once and store it. Returns `{ pkg, version, files, packageJson, cached }`.
 */
export async function loadOrCreateSnapshot({ pkg, version, dir = snapshotsDir(), pack = npmPack } = {}) {
  const cached = readSnapshot({ pkg, version, dir });
  if (cached) return { ...cached, cached: true };
  const tarball = await pack({ spec: `${pkg}@${version}` });
  const snapshot = tarballSnapshot(tarball);
  if (!snapshot.packageJson) throw new Error(`published tarball for ${pkg}@${version} has no package.json`);
  const record = writeSnapshot({ pkg, version, files: snapshot.files, packageJson: snapshot.packageJson, dir });
  return { ...record, cached: false };
}
