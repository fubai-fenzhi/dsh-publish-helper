import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function npmCommand() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

/**
 * Run `npm pack` and return the produced tarball as a Buffer.
 * `spec` is either a directory (local pack) or `name@version` (registry download).
 * Scripts are ignored so packing never runs lifecycle hooks.
 */
export async function npmPack({ spec = '.', cwd, cache, timeoutMs = 120000, run = execFileAsync } = {}) {
  const destination = mkdtempSync(join(tmpdir(), 'publish-helper-pack-'));
  const env = { ...process.env };
  if (cache) env.npm_config_cache = cache;
  const args = ['pack', String(spec), '--ignore-scripts', '--json', '--pack-destination', destination];
  try {
    const { stdout } = await run(npmCommand(), args, {
      cwd: cwd ?? destination,
      env,
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    const parsed = JSON.parse(String(stdout));
    const filename = Array.isArray(parsed) ? parsed[0]?.filename : parsed?.filename;
    if (!filename) throw new Error(`npm pack produced no filename for ${spec}`);
    return readFileSync(join(destination, filename));
  } catch (error) {
    const detail = String(error?.stderr ?? error?.message ?? error).trim().slice(-800);
    throw new Error(`npm pack failed for ${spec}: ${detail}`);
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}
