import { shellText } from './shell-i18n';

/** Le dossier de code qu'une page Projet ouvre dans son Atelier. */
export interface ProjectLink {
  root: string;
}

type Store = Record<string, Record<string, ProjectLink>>;

const KEY = 'blok:projects:v1';
export const PROJECTS_CHANGED = 'blok:projects-changed';

function read(): Store {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Store) : {};
  } catch {
    return {};
  }
}

function write(store: Store): void {
  localStorage.setItem(KEY, JSON.stringify(store));
  window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED));
}

export function projectFor(scope: string, pageId: string): ProjectLink | undefined {
  const link = read()[scope]?.[pageId];
  return typeof link?.root === 'string' && link.root ? { root: link.root } : undefined;
}

export function projectPages(scope: string): string[] {
  return Object.keys(read()[scope] ?? {});
}

export function linkProject(scope: string, pageId: string, root: string): void {
  const path = root.trim();
  if (!path) throw new Error(shellText('Indique le chemin du dossier.'));
  const store = read();
  store[scope] = { ...store[scope], [pageId]: { root: path } };
  write(store);
}

export function unlinkProject(scope: string, pageId: string): void {
  const store = read();
  if (!store[scope]?.[pageId]) return write(store);
  const { [pageId]: _removed, ...rest } = store[scope];
  store[scope] = rest;
  write(store);
}
