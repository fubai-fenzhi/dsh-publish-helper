/** Files a patch release is allowed to touch besides the version field. */
const ALLOWED_DOC = /^(readme|changelog)(\.[^/]*)?$/i;

export function isAllowedDoc(path) {
  return ALLOWED_DOC.test(String(path));
}

/** Compare two `{ path: sha256 }` maps. */
export function diffFileMaps(baseline, next) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [path, hash] of Object.entries(next ?? {})) {
    if (!(path in (baseline ?? {}))) added.push(path);
    else if (baseline[path] !== hash) changed.push(path);
  }
  for (const path of Object.keys(baseline ?? {})) {
    if (!(path in (next ?? {}))) removed.push(path);
  }
  return { added, removed, changed };
}

/** package.json fields that differ, ignoring `version` (the one field a patch may change). */
export function packageJsonFieldChanges(baseline, next) {
  const keys = new Set([...Object.keys(baseline ?? {}), ...Object.keys(next ?? {})]);
  keys.delete('version');
  const changes = [];
  for (const key of [...keys].sort()) {
    if (JSON.stringify(baseline?.[key]) !== JSON.stringify(next?.[key])) changes.push(key);
  }
  return changes;
}

/**
 * Evidence-based change scope: only `package.json` (version field) and root README* / CHANGELOG*
 * may differ between the published baseline and the tarball that is about to be published.
 * Everything else is a violation.
 */
export function evaluateSnapshotDiff({ baseline, next } = {}) {
  const diff = diffFileMaps(baseline?.files, next?.files);
  const violations = [];
  const allowed = [];
  const touch = [...diff.added, ...diff.removed, ...diff.changed];

  for (const path of touch) {
    if (path === 'package.json') continue;
    if (isAllowedDoc(path)) allowed.push(path);
    else violations.push(path);
  }

  const fieldChanges = packageJsonFieldChanges(baseline?.packageJson, next?.packageJson);
  if (fieldChanges.length > 0) violations.push(`package.json(${fieldChanges.join('+')})`);

  const versionChanged = baseline?.packageJson?.version !== next?.packageJson?.version;
  return {
    violations,
    allowed,
    versionChanged,
    fromVersion: baseline?.packageJson?.version ?? null,
    toVersion: next?.packageJson?.version ?? null,
    diff,
  };
}
