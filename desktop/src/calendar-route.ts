import { isGalleryUrl } from './gallery-route';
import { libraryPageUrl, libraryView } from './library-route';

/** The query route was used by earlier builds and can still occur in saved tabs. */
export function isCalendarUrl(url: URL): boolean {
  return url.pathname === '/calendar' || url.pathname === '/calendar/' || url.searchParams.get('view') === 'calendar';
}

export function calendarUrl(from: URL): URL {
  const url = libraryView(from) ? libraryPageUrl(from, null) : new URL(from);
  url.pathname = '/calendar';
  url.searchParams.delete('page');
  url.searchParams.delete('view');
  url.hash = '';
  return url;
}

/**
 * L'URL qu'on peut vraiment ouvrir.
 *
 * Un onglet enregistré sur le calendrier survit à un DMG construit sans lui,
 * et au réglage qu'on vient de couper. Il retombe alors sur l'éditeur plutôt
 * que d'ouvrir une vue que rien ne chargera. Toute autre page est rendue telle
 * quelle : couper le calendrier ne renvoie personne à l'accueil.
 */
export function routeFor(requested: URL, hasCalendar: boolean): URL {
  if (hasCalendar || !isCalendarUrl(requested)) return new URL(requested);
  return editorUrl(requested);
}

export function editorUrl(from: URL): URL {
  const url = libraryView(from) ? libraryPageUrl(from, null) : new URL(from);
  if (isCalendarUrl(url) || isGalleryUrl(url) || libraryView(url)) url.pathname = '/';
  url.searchParams.delete('view');
  return url;
}
