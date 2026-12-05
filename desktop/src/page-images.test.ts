import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageImageReader } from './page-images';

const picture = (src: string, w = 400, h = 300): HTMLImageElement => {
  const image = document.createElement('img');
  Object.defineProperty(image, 'currentSrc', { value: src, configurable: true });
  Object.defineProperty(image, 'naturalWidth', { value: w, configurable: true });
  Object.defineProperty(image, 'naturalHeight', { value: h, configurable: true });
  return image;
};

/** A picture as the reader sees it: inside an image block of the document. */
const inAnImageBlock = (src: string, w = 400, h = 300): HTMLElement => {
  const block = document.createElement('div');
  block.setAttribute('data-blok-element', '');
  block.setAttribute('data-blok-tool', 'image');
  const content = document.createElement('div');
  content.setAttribute('data-blok-element-content', '');
  content.append(picture(src, w, h));
  block.append(content);
  return block;
};

describe('the pictures of the open page', () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement('article');
    document.body.append(host);
  });
  afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

  it('hands over what the reader is looking at, keeping their order', async () => {
    host.append(inAnImageBlock('data:image/png;base64,REPOS'), inAnImageBlock('data:image/png;base64,SURVOL'));
    const read = pageImageReader(() => host);
    expect(await read(new AbortController().signal))
      .toEqual(['data:image/png;base64,REPOS', 'data:image/png;base64,SURVOL']);
  });

  it('skips an icon, so a bullet glyph is not handed over as a picture', async () => {
    host.append(inAnImageBlock('data:image/png;base64,PUCE', 16, 16), inAnImageBlock('data:image/png;base64,VRAIE'));
    expect(await pageImageReader(() => host)(new AbortController().signal))
      .toEqual(['data:image/png;base64,VRAIE']);
  });

  it('skips a narrow vertical rule, which only its width gives away', async () => {
    host.append(inAnImageBlock('data:image/png;base64,FILET', 16, 400), inAnImageBlock('data:image/png;base64,VRAIE'));
    expect(await pageImageReader(() => host)(new AbortController().signal))
      .toEqual(['data:image/png;base64,VRAIE']);
  });

  it('keeps the others when one cannot be read', async () => {
    host.append(inAnImageBlock('http://127.0.0.1/absente.png'), inAnImageBlock('data:image/png;base64,LISIBLE'));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('réseau'); }));
    expect(await pageImageReader(() => host)(new AbortController().signal))
      .toEqual(['data:image/png;base64,LISIBLE']);
  });

  it('leaves the shell\u2019s own furniture out of the page', async () => {
    // What shipped first took every <img> under the document, so a cover, a
    // bookmark card and a gallery tile were handed over as if the reader had
    // put them on the page. Only an image block is the reader\u2019s picture.
    const cover = document.createElement('div');
    cover.setAttribute('data-desktop-cover', '');
    cover.append(picture('data:image/png;base64,COUVERTURE'));
    const card = document.createElement('div');
    card.setAttribute('data-blok-element', '');
    card.setAttribute('data-blok-tool', 'bookmark');
    card.append(picture('data:image/png;base64,APERCU'));
    host.append(cover, card, inAnImageBlock('data:image/png;base64,PAGE'));
    expect(await pageImageReader(() => host)(new AbortController().signal))
      .toEqual(['data:image/png;base64,PAGE']);
  });

  it('stops at six, so a gallery is not shipped as a prompt', async () => {
    for (let i = 0; i < 9; i += 1) host.append(inAnImageBlock(`data:image/png;base64,P${i}`));
    expect(await pageImageReader(() => host)(new AbortController().signal)).toHaveLength(6);
  });
});
