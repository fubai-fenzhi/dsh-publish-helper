import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function npmCommand() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function tail(text, limit = 600) {
  const clean = String(text ?? '').replace(/\r/g, '').trim();
  if (!clean) return '';
  const lastLine = clean.split('\n').filter((line) => line.trim()).slice(-1)[0] ?? '';
  return lastLine.slice(0, limit);
}

export function readTestScript(dir) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const script = pkg?.scripts?.test;
  return typeof script === 'string' && script.trim() ? script.trim() : null;
}

/**
 * Run the package's own test script. Returns `{ ran, exitCode, tail, reason }`.
 * A package without `scripts.test` cannot use patch pre-authorization, because the
 * "tests are green" rule could not be machine-checked.
 */
export async function runPackageTests({ dir, timeoutMs = 600000, run = execFileAsync, now = Date.now } = {}) {
  const script = readTestScript(dir);
  if (!script) {
    return { ran: false, exitCode: null, tail: '', reason: 'package.json has no scripts.test' };
  }
  const startedAt = now();
  try {
    const { stdout, stderr } = await run(npmCommand(), ['test', '--silent'], {
      cwd: dir,
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      shell: process.platform === 'win32',
      env: { ...process.env, npm_config_fund: 'false', npm_config_audit: 'false' },
    });
    return {
      ran: true,
      exitCode: 0,
      tail: tail(stdout || stderr),
      durationMs: now() - startedAt,
      script,
    };
  } catch (error) {
    const output = `${error?.stdout ?? ''}\n${error?.stderr ?? ''}`.trim() || String(error?.message ?? error);
    return {
      ran: true,
      exitCode: typeof error?.code === 'number' ? error.code : 1,
      tail: tail(output),
      durationMs: now() - startedAt,
      script,
      timedOut: error?.killed === true,
    };
  }
}
