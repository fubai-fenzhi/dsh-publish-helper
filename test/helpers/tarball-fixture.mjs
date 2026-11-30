import { gzipSync } from 'node:zlib';

function octal(value, length) {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

/**
 * Build an npm-style tarball (`package/` prefix, ustar) from `{ path: string|Buffer }`.
 * Test-only helper: it lets the tarball snapshot/diff logic run without spawning npm.
 */
export function makeTarball(files, { prefix = 'package/' } = {}) {
  const chunks = [];
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const header = Buffer.alloc(512);
    header.write(`${prefix}${path}`, 0, 100, 'utf8');
    header.write(octal(0o644, 8), 100, 'ascii');
    header.write(octal(0, 8), 108, 'ascii');
    header.write(octal(0, 8), 116, 'ascii');
    header.write(octal(data.length, 12), 124, 'ascii');
    header.write(octal(0, 12), 136, 'ascii');
    header.write('        ', 148, 'ascii');
    header.write('0', 156, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    header.write('00', 263, 'ascii');
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    chunks.push(header, data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

export const PASS = () => ({ ok: true, checks: [] });
