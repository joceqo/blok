import type { PageView } from './page-link';

/** La dernière vue choisie avec le sélecteur, par espace puis par page. */
type Store = Record<string, Record<string, PageView>>;

const KEY = 'blok:page-views:v1';
/** Pages gardées par espace : les plus anciennes s'effacent au-delà. */
const LIMIT = 500;
const VIEWS: readonly string[] = ['document', 'whiteboard', 'atelier'];
const isView = (value: unknown): value is PageView => typeof value === 'string' && VIEWS.includes(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function read(): Store {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return isRecord(data) ? (data as Store) : {};
  } catch {
    return {};
  }
}

export function rememberedView(scope: string, pageId: string): PageView | undefined {
  const pages: unknown = read()[scope];
  if (!isRecord(pages) || !Object.hasOwn(pages, pageId)) return undefined;
  const view = pages[pageId];
  return isView(view) ? view : undefined;
}

export function rememberView(scope: string, pageId: string, view: PageView): void {
  const store = read();
  const current: unknown = store[scope];
  const pages: Record<string, PageView> = {};
  if (isRecord(current)) {
    for (const [id, value] of Object.entries(current)) if (id !== pageId && isView(value)) pages[id] = value;
  }
  pages[pageId] = view;
  const ids = Object.keys(pages);
  for (const id of ids.slice(0, Math.max(0, ids.length - LIMIT))) delete pages[id];
  store[scope] = pages;
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // Stockage plein ou bloqué : la vue ne sera simplement pas reprise.
  }
}

/** La vue demandée par l'URL (`?view=`), absente pour une page ouverte sans précision. */
export function explicitPageView(url: URL): PageView | undefined {
  const views = url.searchParams.getAll('view');
  return views.length === 1 && views[0] !== 'document' && isView(views[0]) ? views[0] : undefined;
}

/**
 * La vue d'ouverture : celle de l'URL, sinon la dernière choisie, sinon `fallback`
 * (Document ; l'Atelier pour la ligne d'un projet). Un Atelier mémorisé retombe
 * sur Document quand la page n'est plus un projet.
 */
export function initialView({ explicit, remembered, isProject, fallback = 'document' }: {
  explicit?: PageView;
  remembered?: PageView;
  isProject: boolean;
  fallback?: PageView;
}): PageView {
  if (explicit) return explicit;
  if (remembered === 'atelier' && !isProject) return 'document';
  return remembered ?? fallback;
}
