/**
 * platform_check: preflight a package directory (or zip) for cross-platform
 * publishing. Checks zip entry separators, per-platform field limits, and
 * internal/sensitive words. Read-only.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join, relative } from 'node:path';

export const PLATFORM_LIMITS = {
  npm: { name: 214, description: 2000 },
  workbuddy: { zipBytes: 3 * 1024 * 1024, name: 64, displayName: 80, description: 1000 },
  xiaping: { title: 50, description: 1000 },
  trae: { title: 50, description: 1000 },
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

export function listZipEntriesWithTar(zip) {
  const result = spawnSync('tar', ['-tf', zip], { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`cannot list zip ${zip}: ${String(result.stderr || '').slice(-300)}`);
  return String(result.stdout || '').split(/\r?\n/).filter(Boolean);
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

function fieldChecks(pkg, skill) {
  const checks = [];
  const add = (platform, field, length, max) => {
    if (length > max) checks.push({ platform, code: 'E_FIELD_LENGTH', field, length, max });
  };
  add('npm', 'name', String(pkg?.name || '').length, PLATFORM_LIMITS.npm.name);
  add('npm', 'description', String(pkg?.description || '').length, PLATFORM_LIMITS.npm.description);
  if (skill) {
    add('workbuddy', 'name', String(skill.name || '').length, PLATFORM_LIMITS.workbuddy.name);
    add('workbuddy', 'display_name', String(skill.display_name || '').length, PLATFORM_LIMITS.workbuddy.displayName);
    add('workbuddy', 'description', String(skill.description || '').length, PLATFORM_LIMITS.workbuddy.description);
    add('xiaping', 'title', String(skill.display_name || skill.name || '').length, PLATFORM_LIMITS.xiaping.title);
    add('xiaping', 'description', String(skill.description || '').length, PLATFORM_LIMITS.xiaping.description);
    add('trae', 'title', String(skill.display_name || skill.name || '').length, PLATFORM_LIMITS.trae.title);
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
export function platformCheck(dir, { listZipEntries = listZipEntriesWithTar } = {}) {
  if (!dir) throw new Error('dir 不能为空');
  if (!existsSync(dir)) throw new Error(`目录/zip 不存在：${dir}`);
  const stat = statSync(dir);
  const items = [];
  const isZip = stat.isFile();
  let zipEntries = [];
  if (isZip) {
    try { zipEntries = listZipEntries(dir); } catch (error) { items.push({ code: 'E_ZIP_READ', level: 'FAIL', message: String(error.message).slice(-300) }); }
    const bad = zipEntries.filter((entry) => entry.includes('\\'));
    if (bad.length) items.push({ code: 'E_ZIP_BACKSLASH', level: 'FAIL', message: `${bad.length} 个 zip entry 含反斜杠`, entries: bad.slice(0, 20) });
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
  items.push(...fieldChecks(pkg, skill).map((hit) => ({ code: hit.code, level: 'FAIL', platform: hit.platform, message: `${hit.platform}.${hit.field} 长度 ${hit.length} > ${hit.max}` })));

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
    counts: { pass: items.filter((i) => i.level === 'PASS').length, fail: failed.length },
  };
}

export function platformCheckText(report) {
  const lines = [`platform_check: ${report.result}（PASS ${report.counts.pass} / FAIL ${report.counts.fail}）`];
  for (const item of report.items) lines.push(`${item.level === 'PASS' ? 'PASS' : 'FAIL'} ${item.code}${item.platform ? ` [${item.platform}]` : ''}：${item.message}`);
  return lines.join('\n');
}

export function packageLabel(dir) {
  return basename(dir);
}
