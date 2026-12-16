/**
 * platform_check: preflight a package directory (or zip) for cross-platform
 * publishing. Checks zip entry separators, per-platform field limits, and
 * internal/sensitive words. Read-only.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

export const PLATFORM_LIMITS = {
  npm: { name: 214, description: 2000 },
  workbuddy: { zipBytes: 3 * 1024 * 1024, name: 64, displayName: 80, description: 1000, required: ['name', 'display_name', 'display_name_en', 'description_zh', 'description_en'] },
  xiaping: { description: 300, descriptionMin: 50 },
  trae: { name: 20, description: 200 },
};

const TEXT_EXT = new Set(['.md', '.json', '.js', '.mjs', '.cjs', '.ts', '.txt', '.yml', '.yaml', '.py', '.sh', '.toml']);
const INTERNAL_WORDS = [
  { code: 'E_INTERNAL_PATH', re: /(?:^|[^A-Za-z])[A-Za-z]:\\|~\/\.dsh\b|\/Users\/|\/home\// },
  { code: 'E_INTERNAL_DIR', re: /\bcoordination\// },
  { code: 'E_INTERNAL_NAME', re: /(?:听澜|阿衡|青禾|停云|司器|拾知|见微|观澜)/ },
];
const SENSITIVE_WORDS = [
  { code: 'E_SENSITIVE_TOKEN', re: /\b(?:SESSDATA|bili_jct|NPM_TOKEN|GH_TOKEN)\b/ },
  { code: 'E_SENSITIVE_SECRET', re: /-----BEGIN [A-Z ]+PRIVATE KEY-----/ },
  { code: 'E_SENSITIVE_ASSIGN', re: /(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*['"][^'"]{6,}['"]/i },
  { code: 'E_SENSITIVE_BEARER', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/ },
];

function readAt(fd, offset, length) {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, offset);
  return buffer.subarray(0, read);
}

function readUInt64(buffer, offset) {
  const low = buffer.readUInt32LE(offset);
  const high = buffer.readUInt32LE(offset + 4);
  return high * 0x100000000 + low;
}

/**
 * List ZIP entry names from the central directory. Do NOT use `tar -tf` here:
 * on Windows, bsdtar normalizes `\` to `/` while listing, which turns a broken
 * archive into a false PASS. Central-directory names preserve the original
 * separator bytes.
 */
export function listZipEntriesCentral(zip) {
  const fd = openSync(zip, 'r');
  try {
    const size = statSync(zip).size;
    const tailLength = Math.min(size, 22 + 65535);
    const tail = readAt(fd, size - tailLength, tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('ZIP 缺 EOCD（不是合法 zip）');
    let count = tail.readUInt16LE(eocd + 10);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) {
      // Zip64: locator sits immediately before EOCD.
      let locator = -1;
      for (let i = eocd - 20; i >= 0; i -= 1) {
        if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x06 && tail[i + 3] === 0x07) { locator = i; break; }
      }
      if (locator < 0) throw new Error('ZIP64 缺 EOCD locator');
      const zip64Offset = readUInt64(tail, locator + 8);
      const zip64 = readAt(fd, zip64Offset, 56);
      if (zip64.length < 56 || zip64.readUInt32LE(0) !== 0x06064b50) throw new Error('ZIP64 EOCD 无效');
      count = readUInt64(zip64, 32);
      cdOffset = readUInt64(zip64, 48);
    }
    if (!count) return [];
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cd = readAt(fd, cdOffset, cdSize || size - cdOffset);
    const names = [];
    let offset = 0;
    for (let index = 0; index < count; index += 1) {
      if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== 0x02014b50) throw new Error(`中央目录第 ${index + 1} 条无效`);
      const nameLength = cd.readUInt16LE(offset + 28);
      const extraLength = cd.readUInt16LE(offset + 30);
      const commentLength = cd.readUInt16LE(offset + 32);
      const name = cd.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
      names.push(name);
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return names;
  } finally {
    closeSync(fd);
  }
}

function walkTextFiles(root, out = []) {
  for (const name of readdirSync(root)) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = join(root, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walkTextFiles(full, out);
    else if (stat.isFile() && TEXT_EXT.has(name.slice(name.lastIndexOf('.')).toLowerCase()) && stat.size <= 300 * 1024) out.push(full);
  }
  return out;
}

function scanWords(root, files) {
  const hits = [];
  for (const file of files) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const rule of [...INTERNAL_WORDS, ...SENSITIVE_WORDS]) {
        if (rule.re.test(line)) hits.push({ code: rule.code, file: relative(root, file), line: index + 1, text: line.trim().slice(0, 160) });
      }
    }
  }
  return hits;
}

function fieldChecks(pkg, skill, dirName) {
  const checks = [];
  const hasText = (value) => String(value ?? '').trim().length > 0;
  const add = (platform, field, length, max, min = 0, level = 'FAIL') => {
    const code = level === 'WARN' ? 'W_WORKBUDDY_FIELD_LENGTH' : 'E_FIELD_LENGTH';
    const suffix = level === 'WARN' ? '（官方未公布，仅告警）' : '';
    if (length > max) checks.push({ platform, code, level, field, length, max, message: `${platform}.${field} 长度 ${length} > ${max}${suffix}` });
    if (min && length < min) checks.push({ platform, code, level, field, length, min, message: `${platform}.${field} 长度 ${length} < ${min}${suffix}` });
  };
  add('npm', 'name', String(pkg?.name || '').length, PLATFORM_LIMITS.npm.name);
  add('npm', 'description', String(pkg?.description || '').length, PLATFORM_LIMITS.npm.description);
  if (skill) {
    if (dirName && skill.name && dirName !== skill.name) checks.push({ platform: 'workbuddy', code: 'E_WORKBUDDY_DIR_NAME', level: 'FAIL', message: `目录名 ${dirName} != SKILL name ${skill.name}` });
    for (const field of PLATFORM_LIMITS.workbuddy.required) {
      if (!hasText(skill[field])) checks.push({ platform: 'workbuddy', code: 'E_WORKBUDDY_FIELDS', level: 'FAIL', message: `WorkBuddy 双语/必填字段缺失：${field}` });
    }
    // WorkBuddy character limits are unproven: WARN only (zip size remains FAIL).
    add('workbuddy', 'name', String(skill.name || '').length, PLATFORM_LIMITS.workbuddy.name, 0, 'WARN');
    add('workbuddy', 'display_name', String(skill.display_name || '').length, PLATFORM_LIMITS.workbuddy.displayName, 0, 'WARN');
    add('workbuddy', 'description', String(skill.description || '').length, PLATFORM_LIMITS.workbuddy.description, 0, 'WARN');
    add('xiaping', 'description', String(skill.description || '').length, PLATFORM_LIMITS.xiaping.description, PLATFORM_LIMITS.xiaping.descriptionMin);
    add('trae', 'name', String(skill.name || '').length, PLATFORM_LIMITS.trae.name);
    add('trae', 'description', String(skill.description || '').length, PLATFORM_LIMITS.trae.description);
  }
  return checks;
}

function parseSkillFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return null;
  const out = {};
  for (const line of match[1].split(/\r?\n/)) {
    const hit = /^([A-Za-z_][\w-]*):\s*(.*?)\s*$/.exec(line);
    if (!hit) continue;
    out[hit[1]] = hit[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

/** Check one package directory or zip. Never writes. */
export function platformCheck(dir, { listZipEntries = listZipEntriesCentral } = {}) {
  if (!dir) throw new Error('dir 不能为空');
  if (!existsSync(dir)) throw new Error(`目录/zip 不存在：${dir}`);
  const stat = statSync(dir);
  const items = [];
  const isZip = stat.isFile();
  let zipEntries = [];
  if (isZip) {
    try { zipEntries = listZipEntries(dir); } catch (error) { items.push({ code: 'E_ZIP_READ', level: 'FAIL', message: String(error.message).slice(-300) }); }
    const bad = zipEntries.filter((entry) => entry.includes('\\'));
    if (bad.length) items.push({ code: 'E_ZIP_BACKSLASH', level: 'FAIL', count: bad.length, message: `${bad.length} 个 zip entry 含反斜杠`, entries: bad.slice(0, 20) });
    else items.push({ code: 'ZIP_SEPARATOR_OK', level: 'PASS', message: `zip entries ${zipEntries.length} 条，反斜杠 0` });
    const bytes = stat.size;
    if (bytes > PLATFORM_LIMITS.workbuddy.zipBytes) items.push({ code: 'E_ZIP_SIZE', level: 'FAIL', platform: 'workbuddy', message: `zip ${bytes}B > 3MB` });
    else items.push({ code: 'ZIP_SIZE_OK', level: 'PASS', platform: 'workbuddy', message: `zip ${bytes}B ≤ 3MB` });
    // A zip cannot be read as a package tree without extracting; report fields as skipped.
    items.push({ code: 'SKIP_FIELDS_ZIP', level: 'PASS', message: 'zip 未解包，字段长度检查跳过（请对解包目录跑）' });
    return summarize(items);
  }

  const pkgPath = join(dir, 'package.json');
  let pkg = null;
  if (existsSync(pkgPath)) {
    try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); items.push({ code: 'PACKAGE_JSON_OK', level: 'PASS', message: 'package.json 可解析' }); }
    catch (error) { items.push({ code: 'E_PACKAGE_JSON', level: 'FAIL', message: String(error.message) }); }
  } else {
    items.push({ code: 'E_NO_PACKAGE_JSON', level: 'FAIL', message: '缺 package.json' });
  }

  const skillPath = join(dir, 'SKILL.md');
  const skill = existsSync(skillPath) ? parseSkillFrontmatter(readFileSync(skillPath, 'utf8')) : null;
  if (skill) items.push({ code: 'SKILL_FRONTMATTER_OK', level: 'PASS', message: `SKILL.md name=${skill.name || '(empty)'}` });
  items.push(...fieldChecks(pkg, skill, basename(dir)));

  const words = scanWords(dir, walkTextFiles(dir));
  for (const hit of words) items.push({ code: hit.code, level: 'FAIL', message: `${hit.file}:${hit.line} ${hit.text}` });
  return summarize(items);
}

function summarize(items) {
  const failed = items.filter((item) => item.level === 'FAIL');
  return {
    result: failed.length ? 'FAIL' : 'PASS',
    items,
    failed,
    counts: { pass: items.filter((i) => i.level === 'PASS').length, warn: items.filter((i) => i.level === 'WARN').length, fail: failed.length },
  };
}

export function platformCheckText(report) {
  const lines = [`platform_check: ${report.result}（PASS ${report.counts.pass} / WARN ${report.counts.warn || 0} / FAIL ${report.counts.fail}）`];
  for (const item of report.items) lines.push(`${item.level} ${item.code}${item.platform ? ` [${item.platform}]` : ''}：${item.message}`);
  return lines.join('\n');
}

export function packageLabel(dir) {
  return basename(dir);
}
