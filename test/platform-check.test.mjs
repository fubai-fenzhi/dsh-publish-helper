import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { platformCheck } from '../lib/platform-check.mjs';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal stored ZIP writer: enough to prove central-directory separator parsing. */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data ?? 'x', 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function packageDir(extra = {}, skillDescription = 'A clean demo skill for taxonomy checks and platform validation.', skillExtra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'platform-check-'));
  const skillName = skillExtra.name || 'demo-skill';
  const dir = join(root, skillName);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'demo-skill',
    version: '1.0.0',
    description: 'A clean demo package.',
    ...extra,
  }), 'utf8');
  const fields = {
    name: skillName,
    display_name: 'Demo',
    display_name_en: 'Demo',
    description: skillDescription,
    description_zh: skillDescription,
    description_en: skillDescription,
    version: '1.0.0',
    author: 'test',
    ...skillExtra,
  };
  const front = Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n');
  writeFileSync(join(dir, 'SKILL.md'), `---\n${front}\n---\n\n# Demo\n`, 'utf8');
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

test('xiaping description boundary: 50/300 pass, 49/301 fail; no xiaping title check', () => {
  const ok = platformCheck(packageDir({}, 'x'.repeat(50)));
  assert.equal(ok.result, 'PASS', 'length 50');
  const atMax = platformCheck(packageDir({}, 'x'.repeat(300)));
  assert.ok(!atMax.failed.some((item) => item.platform === 'xiaping' && item.field === 'description'), '300 must not fail xiaping');
  for (const length of [49, 301]) {
    const bad = platformCheck(packageDir({}, 'x'.repeat(length)));
    assert.equal(bad.result, 'FAIL', `length ${length}`);
    assert.ok(bad.failed.some((item) => item.code === 'E_FIELD_LENGTH' && item.platform === 'xiaping' && item.field === 'description'));
  }
  assert.ok(!platformCheck(packageDir({}, 'x'.repeat(50))).items.some((item) => item.platform === 'xiaping' && item.field === 'title'));
});

test('TRAE boundary: name 20/21 and description 200/201', () => {
  const ok = platformCheck(packageDir({}, 'x'.repeat(200), { name: 'x'.repeat(20) }));
  assert.equal(ok.result, 'PASS', '20/200');
  const longName = platformCheck(packageDir({}, 'x'.repeat(200), { name: 'x'.repeat(21) }));
  assert.equal(longName.result, 'FAIL');
  assert.ok(longName.failed.some((item) => item.platform === 'trae' && item.field === 'name'));
  const longDesc = platformCheck(packageDir({}, 'x'.repeat(201), { name: 'x'.repeat(20) }));
  assert.equal(longDesc.result, 'FAIL');
  assert.ok(longDesc.failed.some((item) => item.platform === 'trae' && item.field === 'description'));
});

test('WorkBuddy character limits are warnings, not FAIL; bilingual fields/dir name still required', () => {
  const warn = platformCheck(packageDir({}, 'A clean demo skill for taxonomy checks and platform validation.', { display_name: 'x'.repeat(81) }));
  assert.equal(warn.result, 'PASS');
  assert.ok(warn.items.some((item) => item.level === 'WARN' && item.code === 'W_WORKBUDDY_FIELD_LENGTH'));
  const missing = platformCheck(packageDir({}, 'A clean demo skill for taxonomy checks and platform validation.', { description_en: '' }));
  assert.equal(missing.result, 'FAIL');
  assert.ok(missing.failed.some((item) => item.code === 'E_WORKBUDDY_FIELDS'));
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

test('central-directory parser catches real Windows backslash entries (tar would normalize)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'platform-realzip-'));
  const badZip = join(dir, 'bad.zip');
  writeFileSync(badZip, makeZip([{ name: 'pkg\\a.md', data: 'bad' }, { name: 'pkg/b.md', data: 'ok' }]));
  const bad = platformCheck(badZip);
  assert.equal(bad.result, 'FAIL');
  assert.ok(bad.failed.some((item) => item.code === 'E_ZIP_BACKSLASH' && item.count === 1 && item.entries.includes('pkg\\a.md')));

  const cleanZip = join(dir, 'clean.zip');
  writeFileSync(cleanZip, makeZip([{ name: 'pkg/a.md', data: 'ok' }, { name: 'pkg/b.md', data: 'ok' }]));
  const clean = platformCheck(cleanZip);
  assert.equal(clean.result, 'PASS');
  assert.ok(clean.items.some((item) => item.code === 'ZIP_SEPARATOR_OK'));
});
