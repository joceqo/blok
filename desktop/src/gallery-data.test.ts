import { describe, expect, it } from 'vitest';

import { assetsOfPage, filterAssets, previewOf, type GalleryAsset } from './gallery-data';

const olly: GalleryAsset = {
  pageId: 'moodboard', pageTitle: 'Moodboard vidéo', blockId: 'bm', type: 'bookmark',
  url: 'https://superolly.app/fr.html', title: 'Olly — Le montage vidéo', description: 'Racontez votre idée',
  image: 'https://superolly.app/og.jpg', domain: 'superolly.app',
};
const hero: GalleryAsset = { pageId: 'site', pageTitle: 'Refonte du site', blockId: 'img', type: 'image', url: '/files/hero.png', caption: 'Écran d’accueil' };
const clip: GalleryAsset = { pageId: 'site', pageTitle: 'Refonte du site', blockId: 'vid', type: 'video', url: '/files/demo.mp4' };
const brief: GalleryAsset = { pageId: 'site', pageTitle: 'Refonte du site', blockId: 'doc', type: 'file', url: '/files/brief.pdf', title: 'brief.pdf' };

describe('assetsOfPage', () => {
  it('keeps the image, video, file and link blocks of a local page, nested ones included', () => {
    const assets = assetsOfPage({ id: 'p', title: 'Page' }, [
      { id: 'a', type: 'paragraph', data: { text: 'hello' } },
      { id: 'b', type: 'image', data: { url: '/files/a.png', caption: 'A' } },
      { id: 'c', type: 'toggle', data: { text: 'more' } },
      { id: 'd', type: 'bookmark', parent: 'c', data: { url: 'https://x.test', title: 'X', image: 'https://x.test/og.png' } },
      { id: 'e', type: 'file', data: { url: '/files/f.zip', name: 'f.zip' } },
    ]);

    expect(assets.map((asset) => [asset.blockId, asset.type, asset.title ?? asset.caption])).toEqual([
      ['b', 'image', 'A'], ['d', 'bookmark', 'X'], ['e', 'file', 'f.zip'],
    ]);
  });

  it('leaves out a block with no URL and an inline data URL, as the server does', () => {
    const assets = assetsOfPage({ id: 'p', title: 'Page' }, [
      { id: 'a', type: 'image', data: { url: '' } },
      { id: 'b', type: 'image', data: { url: 'data:image/png;base64,AAAA' } },
      { id: 'c', type: 'video', data: {} },
    ]);

    expect(assets).toEqual([]);
  });
});

describe('assetsOfPage — links in the text', () => {
  it('keeps each link written in a page once, named by its words, and leaves mail links out', () => {
    const link = (text: string, href: string) => ({ text, marks: { link: { href } } });
    const assets = assetsOfPage({ id: 'p', title: 'Eagle' }, [
      { id: 'a', type: 'paragraph', data: { text: [{ text: 'Voir ' }, link('Dépôt Momento', 'https://github.com/Seaony/Momento')] } },
      { id: 'b', type: 'list', data: { text: [link('Momento', 'https://github.com/Seaony/Momento'), link('écrire', 'mailto:a@b.c')] } },
    ]);

    expect(assets).toEqual([{
      pageId: 'p', pageTitle: 'Eagle', blockId: 'a', type: 'link', url: 'https://github.com/Seaony/Momento',
      title: 'Dépôt Momento', domain: 'github.com',
    }]);
  });
});

describe('filterAssets', () => {
  it('counts a link in the text among the links', () => {
    const momento: GalleryAsset = { pageId: 'p', pageTitle: 'Eagle', blockId: 'a', type: 'link', url: 'https://github.com/Seaony/Momento', title: 'Dépôt Momento' };

    expect(filterAssets([olly, momento, hero], 'bookmark', '')).toEqual([olly, momento]);
  });

  const all = [olly, hero, clip, brief];

  it('keeps one kind', () => {
    expect(filterAssets(all, 'bookmark', '')).toEqual([olly]);
    expect(filterAssets(all, 'all', '')).toEqual(all);
  });

  it('finds an asset by its page, its own words or its site, ignoring case and accents', () => {
    expect(filterAssets(all, 'all', 'refonte')).toEqual([hero, clip, brief]);
    expect(filterAssets(all, 'all', 'ecran')).toEqual([hero]);
    expect(filterAssets(all, 'all', 'SUPEROLLY')).toEqual([olly]);
    expect(filterAssets(all, 'image', 'montage')).toEqual([]);
  });
});

describe('previewOf', () => {
  it('shows an image itself and a link by its preview image', () => {
    expect(previewOf(hero)).toBe('/files/hero.png');
    expect(previewOf(olly)).toBe('https://superolly.app/og.jpg');
    expect(previewOf({ ...olly, image: undefined })).toBeUndefined();
    expect(previewOf(brief)).toBeUndefined();
  });
});
