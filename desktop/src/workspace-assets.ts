/**
 * Les images d'un espace local, rangées comme des fichiers.
 *
 * Une image collée arrive en data URL. Laissée telle quelle, elle vit en
 * base64 dans le JSON de la page : +33 % de taille, et un octet déplacé à
 * chaque frappe. Un dépôt git en garderait une copie entière par commit, sans
 * jamais pouvoir les oublier. Écrite une fois sous le nom de son empreinte,
 * elle devient immuable — git la range une fois, la même image collée dix fois
 * n'occupe qu'un fichier, et éditer le texte ne touche plus un octet binaire.
 *
 * C'est aussi ce que fait Tolaria : la note ne porte jamais le blob.
 */

/** Ce qu'une page peut tenir, et rien d'autre : l'extension finit dans un chemin. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};

const DATA_URL = /^data:([a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*)((?:;[^,;]*)*);base64,([A-Za-z0-9+/]+={0,2})$/i;

/** Le type et le base64 d'une data URL, ou `null` si ce n'en est pas une. */
export function splitDataUrl(url: string): { mime: string; base64: string } | null {
  const found = DATA_URL.exec(url);
  if (!found) return null;
  return { mime: found[1].toLowerCase(), base64: found[3] };
}

/** L'extension d'un type connu, ou `null` : une liste blanche, pas une déduction. */
export function extensionFor(mime: string): string | null {
  return EXTENSIONS[mime.toLowerCase()] ?? null;
}

/**
 * Un nom que le magasin a lui-même fabriqué : 64 caractères d'empreinte, un
 * point, une extension connue. Le nom finit dans un chemin de fichier, donc
 * tout ce qui sort du gabarit est refusé plutôt qu'assaini.
 */
export function isAssetName(name: string): boolean {
  const dot = name.indexOf('.');
  if (dot !== 64) return false;
  if (!/^[0-9a-f]{64}$/.test(name.slice(0, 64))) return false;
  return Object.values(EXTENSIONS).includes(name.slice(65));
}

/** Ce qu'un document porte à la place de l'image : un renvoi, jamais le blob. */
const REFERENCE = 'blok-asset:';

export function assetReference(name: string): string {
  return REFERENCE + name;
}

export function isAssetReference(value: string): boolean {
  return value.startsWith(REFERENCE) && isAssetName(value.slice(REFERENCE.length));
}

/** Ce dont ces fonctions ont besoin de Tauri, et rien de plus. */
export interface AssetBridge {
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  convertFileSrc?(path: string): string;
}

/**
 * Range une image et rend son renvoi.
 *
 * Tout ce qui pourrait faire perdre l'image rend ce qui est entré : pas de
 * disque (un navigateur), un type inconnu, un disque plein. Une image qui
 * s'affiche en base64 vaut mieux qu'une image disparue.
 */
export async function storeAsset(
  value: string,
  workspace: string | undefined,
  bridge: AssetBridge | undefined,
): Promise<string> {
  if (!bridge) return value;
  const parts = splitDataUrl(value);
  if (!parts || extensionFor(parts.mime) === null) return value;
  try {
    const name = await bridge.invoke('save_workspace_asset', {
      data: parts.base64,
      mime: parts.mime,
      ...(workspace === undefined ? {} : { workspace }),
    });
    return typeof name === 'string' && isAssetName(name) ? assetReference(name) : value;
  } catch {
    return value;
  }
}

/**
 * Le renvoi, changé en quelque chose que la vue sait montrer. Le fichier est
 * servi depuis le disque, donc la page ne le reporte pas en mémoire.
 */
export async function resolveAssetReference(
  value: string,
  workspace: string | undefined,
  bridge: AssetBridge | undefined,
): Promise<string> {
  if (!bridge || !isAssetReference(value)) return value;
  try {
    const path = await bridge.invoke('workspace_asset_path', {
      name: value.slice(REFERENCE.length),
      ...(workspace === undefined ? {} : { workspace }),
    });
    if (typeof path !== 'string') return value;
    return bridge.convertFileSrc ? bridge.convertFileSrc(path) : value;
  } catch {
    // Une image supprimée du disque ne doit pas empêcher la page de s'ouvrir.
    return value;
  }
}
