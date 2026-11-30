import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const BLOCK = 512;

function readString(buffer, offset, length) {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function readOctal(buffer, offset, length) {
  const text = readString(buffer, offset, length).trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  return Number.isFinite(value) ? value : 0;
}

function isZeroBlock(buffer, offset) {
  for (let index = offset; index < offset + BLOCK; index += 1) {
    if (buffer[index] !== 0) return false;
  }
  return true;
}

/**
 * Parse a gzipped npm tarball into `{ path, size, sha256, data }` entries.
 * npm tarballs are ustar archives with a `package/` prefix; pax headers are honoured
 * for `path` overrides, GNU long names are honoured for `L` entries.
 * Pure and dependency-free so it runs wherever the plugin runs.
 */
export function readTarGz(buffer) {
  const tar = gunzipSync(buffer);
  const entries = [];
  let offset = 0;
  let pendingPath = null;

  while (offset + BLOCK <= tar.length) {
    if (isZeroBlock(tar, offset)) break;
    const header = tar.subarray(offset, offset + BLOCK);
    const typeflag = String.fromCharCode(header[156] || 48);
    const size = readOctal(header, 124, 12);
    const dataStart = offset + BLOCK;
    const data = tar.subarray(dataStart, dataStart + size);
    const next = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (typeflag === 'x' || typeflag === 'g') {
      // pax extended header: lines like "17 path=package/lib/x.mjs"
      const text = data.toString('utf8');
      const match = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(text);
      if (match) pendingPath = match[1];
      offset = next;
      continue;
    }
    if (typeflag === 'L') {
      pendingPath = readString(data, 0, Math.min(size, 4096)).replace(/\0+$/, '');
      offset = next;
      continue;
    }

    let name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    if (pendingPath) {
      name = pendingPath;
      pendingPath = null;
    }

    if (typeflag === '0' || typeflag === '\0' || typeflag === '7') {
      entries.push({
        path: name,
        size,
        sha256: createHash('sha256').update(data).digest('hex'),
        data,
      });
    }
    offset = next;
  }

  return entries;
}

/**
 * Turn a tarball into `{ files: {path: sha256}, packageJson }` with the `package/`
 * prefix stripped. `packageJson` is the parsed root manifest, or null when absent.
 */
export function tarballSnapshot(buffer, { prefix = 'package/' } = {}) {
  const files = {};
  let packageJson = null;
  for (const entry of readTarGz(buffer)) {
    const path = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path;
    if (!path || path.endsWith('/')) continue;
    files[path] = entry.sha256;
    if (path === 'package.json') {
      try {
        packageJson = JSON.parse(entry.data.toString('utf8'));
      } catch {
        packageJson = null;
      }
    }
  }
  return { files, packageJson };
}

/** Backwards-compatible helper: just the path -> sha256 map. */
export function tarballFileMap(buffer, options) {
  return tarballSnapshot(buffer, options).files;
}
