import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { platformCheck } from '../lib/platform-check.mjs';

const SKILL_SCRIPT = fileURLToPath(new URL('../../dsh-procedures/skills/platform-publish/scripts/platform_check.mjs', import.meta.url));
const V2_DIR = fileURLToPath(new URL('../../coordination/exports/workbuddy/v2', import.meta.url));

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

function skillDirWithFields(fields) {
  const root = mkdtempSync(join(tmpdir(), 'platform-check-fields-'));
  const dir = join(root, 'demo-skill');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'demo-skill',
    version: '1.0.0',
    description: 'A clean demo package.',
  }), 'utf8');
  const front = Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n');
  writeFileSync(join(dir, 'SKILL.md'), `---\n${front}\n---\n\n# Demo\n`, 'utf8');
  return dir;
}

function skillOnlyDir(fields) {
  const root = mkdtempSync(join(tmpdir(), 'platform-check-skillonly-'));
  const dir = join(root, 'demo-skill');
  mkdirSync(dir);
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

test('WorkBuddy required fields enforced only on explicit markers or target platform (npm/DSH skill no false FAIL)', () => {
  const clean = 'A clean demo skill for taxonomy checks and platform validation.';
  const plain = skillDirWithFields({ name: 'demo-skill', description: clean, version: '1.0.0' });
  const skipped = platformCheck(plain);
  assert.equal(skipped.result, 'PASS');
  assert.ok(skipped.items.some((item) => item.code === 'SKIP_WORKBUDDY_FIELDS'));

  const forced = platformCheck(plain, { platforms: ['WorkBuddy'] });
  assert.equal(forced.result, 'FAIL');
  const fields = forced.failed.filter((item) => item.code === 'E_WORKBUDDY_FIELDS').map((item) => item.message.split('：').pop());
  for (const field of ['display_name', 'display_name_en', 'description_zh', 'description_en', 'author']) assert.ok(fields.includes(field), field);
  assert.ok(!fields.includes('name') && !fields.includes('description') && !fields.includes('version'));

  const full = { name: 'demo-skill', description: clean, version: '1.0.0', display_name: 'Demo', display_name_en: 'Demo', description_zh: clean, description_en: clean, author: 'test' };
  assert.equal(platformCheck(skillDirWithFields(full)).result, 'PASS', 'explicit markers -> 8 fields present');
  const noDescription = platformCheck(skillDirWithFields({ ...full, description: '' }));
  assert.equal(noDescription.result, 'FAIL');
  assert.ok(noDescription.failed.some((item) => item.code === 'E_WORKBUDDY_FIELDS' && item.message.endsWith('：description')));
});

test('WorkBuddy skill directory without package.json skips npm fields (no false E_NO_PACKAGE_JSON)', () => {
  const clean = 'A clean demo skill for taxonomy checks and platform validation.';
  const dir = skillOnlyDir({ name: 'demo-skill', description: clean, version: '1.0.0' });
  const report = platformCheck(dir);
  assert.equal(report.result, 'PASS');
  assert.ok(report.items.some((item) => item.code === 'SKIP_NPM_FIELDS'));
  assert.ok(!report.failed.some((item) => item.code === 'E_NO_PACKAGE_JSON'));
});

test('parity: publish-helper platformCheck vs procedures skill script', { skip: !existsSync(SKILL_SCRIPT) }, async () => {
  const { platformCheck: skillCheck } = await import(pathToFileURL(SKILL_SCRIPT).href);
  const clean = 'A clean demo skill for taxonomy checks and platform validation.';
  const fixtures = {
    plain: skillDirWithFields({ name: 'demo-skill', description: clean, version: '1.0.0' }),
    noPackageJson: skillOnlyDir({ name: 'demo-skill', description: clean, version: '1.0.0' }),
    full: skillDirWithFields({ name: 'demo-skill', description: clean, version: '1.0.0', display_name: 'Demo', display_name_en: 'Demo', description_zh: clean, description_en: clean, author: 'test' }),
    missingDesc: skillDirWithFields({ name: 'demo-skill', version: '1.0.0', display_name: 'Demo', display_name_en: 'Demo', description_zh: clean, description_en: clean, author: 'test' }),
  };
  for (const [name, dir] of Object.entries(fixtures)) {
    for (const platforms of [[], ['workbuddy']]) {
      const a = platformCheck(dir, { platforms });
      const b = skillCheck(dir, { platforms });
      assert.equal(a.result, b.result, `${name} ${JSON.stringify(platforms)} result`);
      const aFields = a.failed.filter((item) => item.code === 'E_WORKBUDDY_FIELDS').map((item) => item.message.split('：').pop()).sort();
      const bFields = b.failed.filter((item) => item.code === 'E_WORKBUDDY_FIELDS').map((item) => item.message.split('：').pop()).sort();
      assert.deepEqual(aFields, bFields, `${name} ${JSON.stringify(platforms)} WorkBuddy fields`);
    }
  }
});

test('parity: zip fields + sensitive words are checked like the skill script', async () => {
  const { platformCheck: skillCheck } = await import(pathToFileURL(SKILL_SCRIPT).href);
  const clean = 'A clean demo skill for taxonomy checks and platform validation.';
  const dir = mkdtempSync(join(tmpdir(), 'platform-zip-fields-'));
  const longName = 'x'.repeat(21);
  const good = join(dir, 'long-name-skill.zip');
  writeFileSync(good, makeZip([
    { name: `${longName}/SKILL.md`, data: `---\nname: ${longName}\ndescription: ${clean}\nversion: 1.0.0\n---\n` },
    { name: `${longName}/README.md`, data: 'clean\n' },
  ]));
  const a = platformCheck(good);
  const b = skillCheck(good);
  assert.equal(a.result, b.result, 'trae.name overflow agrees');
  assert.equal(a.result, 'FAIL');
  assert.ok(a.failed.some((item) => item.platform === 'trae' && item.field === 'name'));

  const leaky = join(dir, 'leaky.zip');
  writeFileSync(leaky, makeZip([
    { name: 'demo-skill/SKILL.md', data: `---\nname: demo-skill\ndescription: ${clean}\nversion: 1.0.0\n---\n\ncookie: ${'SESS' + 'DATA'} leaked\n` },
  ]));
  const c = platformCheck(leaky);
  const d = skillCheck(leaky);
  assert.equal(c.result, d.result, 'sensitive word in zip agrees');
  assert.equal(c.result, 'FAIL');
  assert.ok(c.failed.some((item) => item.code === 'E_SENSITIVE_TOKEN'));
});

test('parity: W51 WorkBuddy v2 batch dirs + zips agree 15/15', { skip: !existsSync(SKILL_SCRIPT) || !existsSync(V2_DIR) }, async () => {
  const { platformCheck: skillCheck } = await import(pathToFileURL(SKILL_SCRIPT).href);
  const dirs = [];
  for (const name of readdirSync(V2_DIR)) {
    const inner = join(V2_DIR, name, name);
    if (existsSync(inner) && statSync(inner).isDirectory()) dirs.push(inner);
  }
  const zips = readdirSync(V2_DIR).filter((name) => name.endsWith('.zip')).map((name) => join(V2_DIR, name));
  assert.equal(dirs.length, 15, 'v2 dirs');
  assert.equal(zips.length, 15, 'v2 zips');
  for (const target of [...dirs, ...zips]) {
    const a = platformCheck(target);
    const b = skillCheck(target);
    assert.equal(a.result, b.result, `${target}: helper=${a.result} script=${b.result}`);
  }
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
