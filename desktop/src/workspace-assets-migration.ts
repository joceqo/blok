import { splitDataUrl } from './workspace-assets';

/**
 * Sort les images d'un document déjà écrit.
 *
 * Les espaces d'avant portent leurs images en data URL, à l'endroit que leur
 * bloc a choisi : dans un fichier d'image, dans une couverture, dans une
 * icône. La migration ne peut pas connaître chaque forme, alors elle traverse
 * le document et remplace toute data URL qu'elle croise.
 *
 * À faire avant le premier `git init` d'un espace : l'historique d'un dépôt
 * ne s'allège jamais de ce qu'il a vu passer une fois.
 */
export async function rewriteDataUrls<T>(
  value: T,
  store: (dataUrl: string) => Promise<string>,
): Promise<{ value: T; moved: number }> {
  // La même image collée dans deux blocs ne s'écrit qu'une fois.
  const seen = new Map<string, string>();
  const moved = new Set<string>();

  const walk = async (node: unknown): Promise<unknown> => {
    if (typeof node === 'string') {
      if (!splitDataUrl(node)) return node;
      const known = seen.get(node);
      if (known !== undefined) return known;
      const stored = await store(node);
      seen.set(node, stored);
      if (stored !== node) moved.add(node);
      return stored;
    }
    if (Array.isArray(node)) return await Promise.all(node.map(walk));
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(node)) out[key] = await walk(inner);
      return out;
    }
    return node;
  };

  return { value: (await walk(value)) as T, moved: moved.size };
}

/** Ce dont la migration a besoin d'un espace, et rien de plus. */
export interface MigrationDeps {
  pageIds(): Promise<string[]>;
  read(id: string): Promise<string | null>;
  write(id: string, data: string): Promise<void>;
  store(dataUrl: string): Promise<string>;
}

/**
 * Sort les images de tout un espace, page par page.
 *
 * Une page sans image n'est pas réécrite : la toucher la ferait apparaître
 * dans un commit sans qu'une ligne ait changé. Une page illisible est laissée
 * où elle est — mieux vaut migrer les autres que s'arrêter sur elle.
 */
export async function migrateWorkspaceAssets(
  deps: MigrationDeps,
): Promise<{ pages: number; moved: number }> {
  const report = { pages: 0, moved: 0 };
  for (const id of await deps.pageIds()) {
    const raw = await deps.read(id).catch(() => null);
    if (raw === null || !raw.includes('data:')) continue;
    const parsed: unknown = (() => { try { return JSON.parse(raw); } catch { return undefined; } })();
    if (parsed === undefined) continue;
    const { value, moved } = await rewriteDataUrls(parsed, deps.store);
    if (moved === 0) continue;
    await deps.write(id, JSON.stringify(value)).catch(() => undefined);
    report.pages += 1;
    report.moved += moved;
  }
  return report;
}
