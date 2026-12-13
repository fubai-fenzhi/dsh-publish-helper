import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { platformCheck } from '../lib/platform-check.mjs';

function packageDir(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'platform-check-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'demo-skill',
    version: '1.0.0',
    description: 'A clean demo package.',
    ...extra,
  }), 'utf8');
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: demo-skill\ndisplay_name: Demo\ndescription: A clean demo skill.\n---\n\n# Demo\n', 'utf8');
  return dir;
}

test('clean package directory passes and reports zip separator/field checks', () => {
  const report = platformCheck(packageDir());
  assert.equal(report.result, 'PASS');
  assert.ok(report.items.some((item) => item.code === 'PACKAGE_JSON_OK'));
  assert.ok(report.items.some((item) => item.code === 'SKILL_FRONTMATTER_OK'));
});

test('too-long platform field fails with E_FIELD_LENGTH', () => {
  const dir = packageDir({ description: 'x'.repeat(2001) });
  const report = platformCheck(dir);
  assert.equal(report.result, 'FAIL');
  assert.ok(report.failed.some((item) => item.code === 'E_FIELD_LENGTH' && item.platform === 'npm'));
});

test('internal words / absolute paths fail with an explicit item', () => {
  const dir = packageDir();
  writeFileSync(join(dir, 'NOTE.md'), 'see coordination/secret for details\n', 'utf8');
  const report = platformCheck(dir);
  assert.equal(report.result, 'FAIL');
  assert.ok(report.failed.some((item) => item.code === 'E_INTERNAL_DIR'));
});

test('zip backslash entries fail, clean zip entries pass', () => {
  const zip = join(mkdtempSync(join(tmpdir(), 'platform-zip-')), 'pkg.zip');
  writeFileSync(zip, 'not-a-real-zip', 'utf8');
  const bad = platformCheck(zip, { listZipEntries: () => ['pkg\\a.md', 'pkg/b.md'] });
  assert.equal(bad.result, 'FAIL');
  assert.ok(bad.failed.some((item) => item.code === 'E_ZIP_BACKSLASH'));
  assert.deepEqual(bad.failed.find((item) => item.code === 'E_ZIP_BACKSLASH').entries, ['pkg\\a.md']);
  const ok = platformCheck(zip, { listZipEntries: () => ['pkg/a.md', 'pkg/b.md'] });
  assert.equal(ok.result, 'PASS');
  assert.ok(ok.items.some((item) => item.code === 'ZIP_SEPARATOR_OK'));
});
