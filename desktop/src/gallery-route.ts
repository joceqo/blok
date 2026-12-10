import { libraryPageUrl, libraryView } from './library-route';

/** La galerie des assets de l'espace : `/gallery`, à côté de `/calendar`. */
export function isGalleryUrl(url: URL): boolean {
  return url.pathname === '/gallery' || url.pathname === '/gallery/';
}

export function galleryUrl(from: URL): URL {
  const url = libraryView(from) ? libraryPageUrl(from, null) : new URL(from);
  url.pathname = '/gallery';
  url.searchParams.delete('page');
  url.searchParams.delete('view');
  url.hash = '';
  return url;
}
