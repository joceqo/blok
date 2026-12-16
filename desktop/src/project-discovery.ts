import { nativeBridge } from './native-runtime';
import { linkProject, projectLinks, restoreProjectLinks, type ProjectLink } from './project-links';
import { shellText } from './shell-i18n';

/** Un dossier de `~/Blok/projets` que le Mac a reconnu comme projet. */
export interface DiscoveredProject {
  root: string;
  name: string;
  /** La page que le projet désigne dans son `blok.json` (`"page"`). */
  pageId?: string | null;
}

export interface PageSummary { id: string; title: string }

export type ProjectLinkAction =
  | { kind: 'link'; pageId: string; root: string }
  | { kind: 'create'; title: string; root: string };

function trimmed(root: string): string {
  const value = root.trim();
  return value.length > 1 ? value.replace(/\/+$/, '') : value;
}

/** Un chemin `~/…` et le même chemin écrit en entier désignent le même dossier. */
export function sameRoot(a: string, b: string): boolean {
  const [left, right] = [trimmed(a), trimmed(b)];
  if (left === right) return true;
  const [tilde, full] = left.startsWith('~/') ? [left, right] : [right, left];
  if (!tilde.startsWith('~/') || !full.startsWith('/')) return false;
  const rest = tilde.slice(1);
  return full.endsWith(rest) && /^\/(?:Users|home)\/[^/]+$|^\/root$/.test(full.slice(0, -rest.length));
}

const titleKey = (title: string) => title.trim().toLocaleLowerCase();

/**
 * Ce qu'il faut faire pour que chaque projet trouvé ait sa page dans cet espace.
 * Un dossier ou une page déjà reliés ne bougent jamais. Une page désignée par
 * `blok.json` passe d'abord, puis une page du même titre, sinon une nouvelle
 * page au nom du dossier. Un projet qui désigne une page absente d'ici
 * appartient à un autre espace : il n'y crée rien.
 */
export function planProjectLinks(
  discovered: readonly DiscoveredProject[],
  links: Readonly<Record<string, ProjectLink>>,
  pages: readonly PageSummary[],
): ProjectLinkAction[] {
  const roots = Object.values(links).map((link) => link.root);
  const taken = new Set(Object.keys(links));
  const actions: ProjectLinkAction[] = [];
  for (const project of discovered) {
    const { root, name } = project;
    if (!root?.trim() || !name?.trim() || roots.some((known) => sameRoot(known, root))) continue;
    roots.push(root);
    const pinned = project.pageId ? pages.find((page) => page.id === project.pageId) : undefined;
    if (pinned) {
      if (!taken.has(pinned.id)) {
        taken.add(pinned.id);
        actions.push({ kind: 'link', pageId: pinned.id, root });
      }
      continue;
    }
    const named = pages.find((page) => !taken.has(page.id) && titleKey(page.title) === titleKey(name));
    if (named) {
      taken.add(named.id);
      actions.push({ kind: 'link', pageId: named.id, root });
    } else if (!project.pageId) {
      actions.push({ kind: 'create', title: name.trim(), root });
    }
  }
  return actions;
}

export interface ProjectHost {
  /** `workspaceKey(ref)` de l'espace. */
  scope: string;
  pages(): readonly PageSummary[];
  /** Crée une page sans l'ouvrir et renvoie son id, ou rien si l'espace refuse. */
  createPage(title: string): Promise<string | null | undefined>;
}

async function apply(host: ProjectHost, discovered: readonly DiscoveredProject[]): Promise<string[]> {
  const linked: string[] = [];
  for (const action of planProjectLinks(discovered, projectLinks(host.scope), host.pages())) {
    const pageId = action.kind === 'link' ? action.pageId : await host.createPage(action.title);
    if (!pageId) continue;
    linkProject(host.scope, pageId, action.root);
    linked.push(pageId);
  }
  return linked;
}

function discoveredFrom(value: unknown): DiscoveredProject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const { root, name, pageId } = (item ?? {}) as Record<string, unknown>;
    if (typeof root !== 'string' || typeof name !== 'string') return [];
    return [{ root, name, ...(typeof pageId === 'string' ? { pageId } : {}) }];
  });
}

const running = new Map<string, Promise<void>>();

/**
 * Au chargement d'un espace : reprend les liens gardés sur le Mac, puis relie
 * chaque dossier de `~/Blok/projets` à sa page, en la créant au besoin.
 */
export function autoLinkProjects(host: ProjectHost & { canCreate: boolean }): Promise<void> {
  const pending = running.get(host.scope);
  if (pending) return pending;
  const work = (async () => {
    const native = nativeBridge();
    if (!native) return;
    const saved = await native.invoke('project_links_load', {}).catch(() => null);
    if (typeof saved === 'string') restoreProjectLinks(saved);
    if (!host.canCreate) return;
    const discovered = await native.invoke('projects_discover', {}).catch(() => null);
    await apply(host, discoveredFrom(discovered));
  })().finally(() => running.delete(host.scope));
  running.set(host.scope, work);
  return work;
}

/**
 * « Ajouter un projet » : relie le dossier à une page à son nom, créée au
 * besoin. Renvoie la page du projet, déjà reliée ou nouvelle.
 */
export async function addProject(host: ProjectHost, path: string): Promise<string | undefined> {
  const root = trimmed(path);
  if (!root) throw new Error(shellText('Indique le chemin du dossier.'));
  const existing = Object.entries(projectLinks(host.scope)).find(([, link]) => sameRoot(link.root, root));
  if (existing) return existing[0];
  const native = nativeBridge();
  const info = native ? (await native.invoke('project_inspect', { root })) as { name?: unknown } : undefined;
  const name = typeof info?.name === 'string' && info.name ? info.name : root.split('/').pop() ?? root;
  const [pageId] = await apply(host, [{ root, name }]);
  return pageId;
}
