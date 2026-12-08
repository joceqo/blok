import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GalleryAsset } from './gallery-data';
import { mountGallery } from './gallery-view';

const assets: GalleryAsset[] = [
  {
    pageId: 'moodboard', pageTitle: 'Moodboard', blockId: 'bm', type: 'bookmark', url: 'https://superolly.app/fr.html',
    title: 'Olly — Le montage vidéo', image: 'https://superolly.app/og.jpg', domain: 'superolly.app',
  },
  { pageId: 'site', pageTitle: 'Refonte du site', blockId: 'img', type: 'image', url: '/files/hero.png', caption: 'Écran d’accueil' },
  { pageId: 'site', pageTitle: 'Refonte du site', blockId: 'doc', type: 'file', url: '/files/brief.pdf', title: 'brief.pdf' },
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const tiles = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-desktop-gallery-tile]')];
const labels = (host: HTMLElement) => tiles(host).map((tile) => tile.getAttribute('aria-label'));

let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('section');
  document.body.append(host);
});
afterEach(() => {
  host.remove();
  vi.restoreAllMocks();
});

describe('mountGallery', () => {
  it('shows one tile per asset, each naming itself and the page it lives on', async () => {
    const gallery = mountGallery(host, { load: async () => assets, open: vi.fn() });
    await settle();

    expect(labels(host)).toEqual([
      'Olly — Le montage vidéo, dans Moodboard',
      'Écran d’accueil, dans Refonte du site',
      'brief.pdf, dans Refonte du site',
    ]);
    expect(host.querySelector('img[src="https://superolly.app/og.jpg"]')).not.toBeNull();
    gallery.destroy();
  });

  it('names an untitled image by its kind, not by the end of its URL', async () => {
    const gallery = mountGallery(host, {
      load: async () => [{ pageId: 'mood', pageTitle: 'Moodboard', blockId: 'x', type: 'image', url: 'https://picsum.photos/id/1/600/500' }],
      open: vi.fn(),
    });
    await settle();

    expect(labels(host)).toEqual(['Image, dans Moodboard']);
    expect(host.querySelector('[data-desktop-gallery-name]')).toBeNull();
    gallery.destroy();
  });

  it('opens the page at the block a tile came from', async () => {
    const open = vi.fn();
    const gallery = mountGallery(host, { load: async () => assets, open });
    await settle();

    tiles(host)[1]?.click();

    expect(open).toHaveBeenCalledWith('site', 'img');
    gallery.destroy();
  });

  it('narrows to one kind, and to what the search names', async () => {
    const gallery = mountGallery(host, { load: async () => assets, open: vi.fn() });
    await settle();

    host.querySelector<HTMLButtonElement>('[data-desktop-gallery-filter="bookmark"]')?.click();
    expect(labels(host)).toEqual(['Olly — Le montage vidéo, dans Moodboard']);
    expect(host.querySelector('[data-desktop-gallery-filter="bookmark"]')?.getAttribute('aria-pressed')).toBe('true');

    host.querySelector<HTMLButtonElement>('[data-desktop-gallery-filter="all"]')?.click();
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error('no search field');
    search.value = 'refonte';
    search.dispatchEvent(new Event('input'));
    expect(labels(host)).toEqual(['Écran d’accueil, dans Refonte du site', 'brief.pdf, dans Refonte du site']);
    gallery.destroy();
  });

  it('asks the workspace for a readable address before showing a private file', async () => {
    const resolve = vi.fn(async (url: string) => `https://espace.test${url}?grant=ok`);
    const gallery = mountGallery(host, { load: async () => assets, open: vi.fn(), resolve });
    await settle();
    await settle();

    expect(resolve).toHaveBeenCalledWith('/files/hero.png');
    expect(host.querySelector('img[src="https://espace.test/files/hero.png?grant=ok"]')).not.toBeNull();
    expect(host.querySelector('img[src="/files/hero.png"]')).toBeNull();
    gallery.destroy();
  });

  it('signs a file again when its address expired before the image scrolled into view', async () => {
    let n = 0;
    const resolve = vi.fn(async (url: string) => `https://espace.test${url}?grant=${++n}`);
    const gallery = mountGallery(host, { load: async () => [assets[1]].filter((a) => a !== undefined), open: vi.fn(), resolve });
    await settle();
    await settle();

    host.querySelector('img')?.dispatchEvent(new Event('error'));
    await settle();

    expect(host.querySelector('img')?.getAttribute('src')).toBe('https://espace.test/files/hero.png?grant=2');
    host.querySelector('img')?.dispatchEvent(new Event('error'));
    await settle();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('[data-desktop-gallery-media][data-empty] svg')).not.toBeNull();
    gallery.destroy();
  });

  it('shows the first frame of a video, which WebKit leaves blank with metadata alone', async () => {
    const gallery = mountGallery(host, {
      load: async () => [{ pageId: 'p', pageTitle: 'Démo', blockId: 'v', type: 'video', url: '/files/demo.mp4' }],
      open: vi.fn(),
      resolve: async (url) => `https://espace.test${url}?grant=ok`,
    });
    await settle();
    await settle();

    expect(host.querySelector('video')?.getAttribute('src')).toBe('https://espace.test/files/demo.mp4?grant=ok#t=0.1');
    gallery.destroy();
  });

  it('asks for the card of a link that has none yet, and shows its image', async () => {
    const preview = vi.fn(async () => ({ image: 'https://github.com/og.png', domain: 'github.com' }));
    const gallery = mountGallery(host, {
      load: async () => [{ pageId: 'p', pageTitle: 'Eagle', blockId: 'a', type: 'link', url: 'https://github.com/Seaony/Momento', title: 'Dépôt Momento' }],
      open: vi.fn(),
      preview,
    });
    await settle();
    await settle();
    await settle();

    expect(preview).toHaveBeenCalledWith({ url: 'https://github.com/Seaony/Momento', pageId: 'p' });
    expect(host.querySelector('img[src="https://github.com/og.png"]')).not.toBeNull();
    expect(labels(host)).toEqual(['Dépôt Momento, dans Eagle']);
    gallery.destroy();
  });

  it('asks for at most four cards at a time', async () => {
    const pending: (() => void)[] = [];
    const preview = vi.fn(() => new Promise<{ image?: string }>((done) => { pending.push(() => done({})); }));
    const links = Array.from({ length: 6 }, (_, i) => ({
      pageId: 'p', pageTitle: 'Liens', blockId: `b${i}`, type: 'link' as const, url: `https://site${i}.test/`,
    }));
    const gallery = mountGallery(host, { load: async () => links, open: vi.fn(), preview });
    await settle();

    expect(preview).toHaveBeenCalledTimes(4);
    pending.shift()?.();
    await settle();
    expect(preview).toHaveBeenCalledTimes(5);
    gallery.destroy();
  });

  it('says so when the workspace holds no asset yet', async () => {
    const gallery = mountGallery(host, { load: async () => [], open: vi.fn() });
    await settle();

    expect(tiles(host)).toEqual([]);
    expect(host.textContent).toContain('Aucun asset');
    gallery.destroy();
  });

  it('says the list could not be read, instead of showing an empty gallery', async () => {
    const gallery = mountGallery(host, { load: async () => { throw new Error('down'); }, open: vi.fn() });
    await settle();

    expect(host.textContent).toContain('Impossible de charger les assets');
    gallery.destroy();
  });
});
