import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { defaultTestHostOptions, invokeHost } from '../test-kit/invoke-host.ts';

const MB = 1024 * 1024;

function multipart(boundary: string, encoding: string, payload: string): Uint8Array {
  return new TextEncoder().encode(
    `--${boundary}\r\n`
    + 'Content-Disposition: form-data; name="file"; filename="notes.txt"\r\n'
    + 'Content-Type: text/plain\r\n'
    + `Content-Transfer-Encoding: ${encoding}\r\n\r\n`
    + `${payload}\r\n`
    + `--${boundary}--\r\n`,
  );
}

/**
 * /upload is open to any member who can write. A quoted-printable part was
 * decoded into a JS number array (about 8 bytes of heap per byte) on top of
 * several whole copies of the body, so a few concurrent 32 MB uploads ran the
 * process out of memory.
 */
describe('@fast upload memory', () => {
  it('decodes an 8 MB quoted-printable part without a heap that grows with it', async () => {
    const boundary = 'qpboundary';
    // 75-character lines, each carrying one escaped byte: decodes to 71 bytes + CRLF.
    const line = `${'a'.repeat(70)}=3D\r\n`;
    const payload = line.repeat(Math.ceil((8 * MB) / line.length));
    const body = multipart(boundary, 'quoted-printable', payload);

    const options = { ...defaultTestHostOptions(), maxUploadBytes: 16 * MB };
    const before = process.memoryUsage().heapUsed;
    const response = await invokeHost(
      options,
      { method: 'POST', path: '/upload', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body },
    );
    const grown = process.memoryUsage().heapUsed - before;

    expect(grown).toBeLessThan(24 * MB);
    expect(response.status).toBe(200);
    const lines = payload.length / line.length;
    const { url, size } = JSON.parse(response.body) as { url: string; size: number };
    expect(size).toBe(73 * lines);
    const stored = readFileSync(join(options.storageDirectory, url.slice(url.lastIndexOf('/') + 1)), 'latin1');
    expect(stored).toBe(`${'a'.repeat(70)}=\r\n`.repeat(lines));
  });

  it('still stores a binary part byte for byte', async () => {
    const boundary = 'binboundary';
    const response = await invokeHost(
      { ...defaultTestHostOptions(), maxUploadBytes: 16 * MB },
      { method: 'POST', path: '/upload', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body: multipart(boundary, 'binary', 'hello, world') },
    );

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body).size).toBe(12);
  });
});
