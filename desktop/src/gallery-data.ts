/**
 * Les assets d'un espace : chaque bloc image, vidéo, fichier ou lien, avec la
 * page qui le porte. Un asset n'est pas une donnée à part : c'est un bloc, et la
 * galerie n'est qu'une façon de les regarder tous à la fois.
 */

export const GALLERY_TYPES = ['image', 'video', 'file', 'bookmark'] as const;
/** `link` : un lien écrit dans le texte d'une page, pas un bloc à lui. */
export type GalleryType = typeof GALLERY_TYPES[number] | 'link';
/** Le filtre « Liens » (`bookmark`) montre les signets et les liens du texte. */
export type GalleryFilter = 'all' | Exclude<GalleryType, 'link'>;

/** Le même objet que la route `/gallery` du serveur. */
export interface GalleryAsset {
  pageId: string;
  pageTitle: string;
  blockId: string;
  type: GalleryType;
  url: string;
  caption?: string;
  /** Le titre d'un lien, ou le nom d'un fichier. */
  title?: string;
  description?: string;
  /** L'image d'aperçu d'un lien. */
  image?: string;
  favicon?: string;
  domain?: string;
  mimeType?: string;
}

interface SavedBlock {
  id?: string;
  type: string;
  /** Un bloc imbriqué : la galerie le garde comme les autres. */
  parent?: string;
  data?: Record<string, unknown>;
}

const isGalleryType = (type: string): type is GalleryType => (GALLERY_TYPES as readonly string[]).includes(type);
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value : undefined;

const hostOf = (link: string): string | undefined => {
  try { return new URL(link).hostname; } catch { return undefined; }
};

/** Chaque segment de texte riche portant un lien, où que la donnée du bloc le range. */
function linkSegments(value: unknown, found: { href: string; text: string }[] = []): { href: string; text: string }[] {
  if (Array.isArray(value)) {
    for (const item of value) linkSegments(item, found);
  } else if (typeof value === 'object' && value !== null) {
    const href: unknown = (value as { marks?: { link?: { href?: unknown } } }).marks?.link?.href;
    if (typeof href === 'string') found.push({ href, text: String((value as { text?: unknown }).text ?? '').trim() });
    else for (const child of Object.values(value)) linkSegments(child, found);
  }
  return found;
}

/**
 * Les assets d'une page enregistrée, dans l'ordre de la page. Un espace local
 * n'a pas de serveur pour les lister : la galerie lit ses pages elle-même, avec
 * les mêmes règles que la route serveur.
 */
export function assetsOfPage(page: { id: string; title: string }, blocks: readonly SavedBlock[]): GalleryAsset[] {
  const assets: GalleryAsset[] = [];
  for (const block of blocks) {
    if (!isGalleryType(block.type) || block.id === undefined) continue;
    const data = block.data ?? {};
    const url = text(data.url);
    // Une image collée en ligne pèse des mégaoctets : le serveur la laisse de côté, la galerie aussi.
    if (url === undefined || /^data:/i.test(url)) continue;
    const asset: GalleryAsset = { pageId: page.id, pageTitle: page.title, blockId: block.id, type: block.type, url };
    const title = text(data.title) ?? text(data.name);
    const fields = {
      caption: text(data.caption), title, description: text(data.description), image: text(data.image),
      favicon: text(data.favicon), domain: text(data.domain), mimeType: text(data.mimeType),
    };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) (asset as unknown as Record<string, string>)[key] = value;
    }
    assets.push(asset);
  }
  // Puis ses liens écrits dans le texte, une fois chacun, nommés par leurs mots.
  const seen = new Set<string>();
  for (const block of blocks) {
    if (block.id === undefined) continue;
    for (const { href, text: words } of linkSegments(block.data)) {
      if (!/^https?:\/\//i.test(href) || seen.has(href)) continue;
      seen.add(href);
      const link: GalleryAsset = { pageId: page.id, pageTitle: page.title, blockId: block.id, type: 'link', url: href };
      if (words !== '') link.title = words;
      const domain = hostOf(href);
      if (domain !== undefined) link.domain = domain;
      assets.push(link);
    }
  }
  return assets;
}

/** Sans casse ni accents : « ecran » trouve « Écran ». */
const folded = (value: string): string => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function filterAssets(assets: readonly GalleryAsset[], filter: GalleryFilter, query: string): GalleryAsset[] {
  const words = folded(query).split(/\s+/).filter(Boolean);
  return assets.filter((asset) => {
    const kind = asset.type === 'link' ? 'bookmark' : asset.type;
    if (filter !== 'all' && kind !== filter) return false;
    if (words.length === 0) return true;
    const haystack = folded([
      asset.pageTitle, asset.caption, asset.title, asset.description, asset.domain, asset.url,
    ].filter(Boolean).join(' '));
    return words.every((word) => haystack.includes(word));
  });
}

/** Ce que la tuile affiche en grand : l'image elle-même, ou l'aperçu d'un lien. */
export function previewOf(asset: GalleryAsset): string | undefined {
  if (asset.type === 'image') return asset.url;
  if (asset.type === 'bookmark' || asset.type === 'link') return asset.image;
  return undefined;
}
