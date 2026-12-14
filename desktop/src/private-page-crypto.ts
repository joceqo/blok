import type { OutputBlockData } from '../../types';

/**
 * Le chiffrement d'une page privée. Tout se passe dans l'app : le serveur, les
 * index et la sauvegarde git ne voient que l'enveloppe. Le titre est chiffré
 * avec le corps, sinon le nom de la page la trahirait.
 */
export interface SealedPage {
  v: 1;
  alg: 'AES-256-GCM';
  iv: string;
  ct: string;
}

export interface PlainPage {
  title: string;
  blocks: OutputBlockData[];
}

/** Recommandation OWASP 2023 pour PBKDF2-SHA256. */
export const KDF_ITERATIONS = 600_000;

export const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';

  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);

  return btoa(binary);
};
export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

  return bytes;
};

export const newSalt = (): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(16));

export async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations = KDF_ITERATIONS): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);

  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealPage(page: PlainPage, key: CryptoKey): Promise<SealedPage> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ title: page.title, blocks: page.blocks }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));

  return { v: 1, alg: 'AES-256-GCM', iv: toBase64(iv), ct: toBase64(ct) };
}

/** Rejette une mauvaise clé comme une enveloppe modifiée : GCM vérifie les deux. */
export async function openPage(sealed: SealedPage, key: CryptoKey): Promise<PlainPage> {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(sealed.iv) }, key, fromBase64(sealed.ct));

  return JSON.parse(new TextDecoder().decode(plain)) as PlainPage;
}

export function isSealedContent(content: unknown): content is { sealed: SealedPage } {
  const sealed = (content as { sealed?: Partial<SealedPage> } | null)?.sealed;

  return sealed?.v === 1 && sealed.alg === 'AES-256-GCM' && typeof sealed.iv === 'string' && typeof sealed.ct === 'string';
}
