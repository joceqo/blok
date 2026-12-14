import { describe, expect, it } from 'vitest';
import { newWorkspaceKey } from './private-page-keys';
import { openFile, SEALED_FILE_TYPE, sealFile } from './private-page-files';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

describe('private page files', () => {
  it('gives back the same bytes and type after a round trip', async () => {
    const key = await newWorkspaceKey();
    const sealed = await sealFile(new Blob([png], { type: 'image/png' }), key);
    const opened = await openFile(sealed, key);

    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(png);
    expect(opened.type).toBe('image/png');
  });

  it('sends an opaque file: no image signature, no image type', async () => {
    const sealed = await sealFile(new Blob([png], { type: 'image/png' }), await newWorkspaceKey());
    const head = new Uint8Array(await sealed.arrayBuffer()).slice(0, 64);

    expect(sealed.type).toBe(SEALED_FILE_TYPE);
    expect(Buffer.from(head).includes(Buffer.from('PNG'))).toBe(false);
    expect(Buffer.from(new Uint8Array(await sealed.arrayBuffer())).includes(Buffer.from('image/png'))).toBe(false);
  });

  it('refuses another key', async () => {
    const sealed = await sealFile(new Blob([png], { type: 'image/png' }), await newWorkspaceKey());

    await expect(openFile(sealed, await newWorkspaceKey())).rejects.toThrow();
  });
});
