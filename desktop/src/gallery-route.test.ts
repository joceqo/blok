import { describe, expect, it } from 'vitest';
import { editorUrl } from './calendar-route';
import { galleryUrl, isGalleryUrl } from './gallery-route';

const url = (href: string) => new URL(href, 'https://blok.test');

describe('gallery route', () => {
  it('recognises the gallery path, with or without its slash, and nothing else', () => {
    expect(isGalleryUrl(url('/gallery'))).toBe(true);
    expect(isGalleryUrl(url('/gallery/'))).toBe(true);
    expect(isGalleryUrl(url('/calendar'))).toBe(false);
    expect(isGalleryUrl(url('/?page=abc'))).toBe(false);
  });

  it('opens the gallery from a page, keeping the workspace and dropping the page', () => {
    const next = galleryUrl(url('/?workspace=w&page=abc#block'));

    expect(next.pathname).toBe('/gallery');
    expect(next.searchParams.get('workspace')).toBe('w');
    expect(next.searchParams.has('page')).toBe(false);
    expect(next.hash).toBe('');
  });

  it('leaves the gallery for the editor', () => {
    expect(editorUrl(url('/gallery?workspace=w')).pathname).toBe('/');
  });
});
