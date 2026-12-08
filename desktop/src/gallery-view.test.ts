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
