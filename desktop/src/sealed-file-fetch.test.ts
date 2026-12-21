import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSealedFiles } from './sealed-file-fetch';

let unmount: (() => void) | undefined;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => {
  unmount?.();
  unmount = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('files of a private page, on this Mac', () => {
  it('decrypts a sealed file when the app fetches it, and leaves other files alone', async () => {
    const network = vi.fn(async (input: RequestInfo | URL) => new Response('opaque:' + String(input)));
    vi.stubGlobal('fetch', network);
    unmount = mountSealedFiles(async (sealed) => new Blob(['clair:' + await sealed.text()], { type: 'text/csv' }));

    const sealed = await fetch('https://blok.test/files/' + 'a'.repeat(32) + '.bin#blok-sealed');
    const plain = await fetch('https://blok.test/files/photo.png');

    expect(await sealed.text()).toBe('clair:opaque:https://blok.test/files/' + 'a'.repeat(32) + '.bin');
    expect(sealed.headers.get('content-type')).toBe('text/csv');
    expect(await plain.text()).toBe('opaque:https://blok.test/files/photo.png');
    vi.unstubAllGlobals();
  });

  it('downloads a sealed file decrypted, under its own name, when its link is clicked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('opaque')));
    const created = vi.fn(() => 'blob:clair');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (this.download) saved.push(this.download + ' ' + this.href);
    });
    unmount = mountSealedFiles(async () => new Blob(['date,montant'], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = 'https://blok.test/files/' + 'a'.repeat(32) + '.bin#blok-sealed';
    link.setAttribute('download', 'releve-2026-01.csv');
    link.textContent = 'releve-2026-01.csv';
    document.body.append(link);

    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(saved).toEqual(['releve-2026-01.csv blob:clair']));
    vi.unstubAllGlobals();
  });
});
