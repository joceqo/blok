import { deriveKey, fromBase64, KDF_ITERATIONS, newSalt, toBase64 } from './private-page-crypto';

/**
 * La clé des pages privées d'un espace. Une seule clé aléatoire chiffre toutes
 * les pages. Le trousseau macOS la garde derrière Touch ID pour l'usage de tous
 * les jours ; le mot de passe de secours la garde chiffrée, pour un autre Mac
 * ou la lecture d'une sauvegarde.
 */
export interface WrappedKey {
  v: 1;
  kdf: { alg: 'PBKDF2-SHA256'; salt: string; iterations: number };
  iv: string;
  ct: string;
}

const AES = { name: 'AES-GCM', length: 256 } as const;

export const newWorkspaceKey = (): Promise<CryptoKey> =>
  crypto.subtle.generateKey(AES, true, ['encrypt', 'decrypt']);

/** La clé en texte, pour le trousseau. Ne l'écrire nulle part ailleurs. */
export async function exportKey(key: CryptoKey): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

export const importKey = (raw: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', fromBase64(raw), AES, true, ['encrypt', 'decrypt']);

export async function wrapWithPassword(key: CryptoKey, password: string, iterations = KDF_ITERATIONS): Promise<WrappedKey> {
  const salt = newSalt();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapping = await deriveKey(password, salt, iterations);
  const raw = await crypto.subtle.exportKey('raw', key);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapping, raw));

  return { v: 1, kdf: { alg: 'PBKDF2-SHA256', salt: toBase64(salt), iterations }, iv: toBase64(iv), ct: toBase64(ct) };
}

export async function unwrapWithPassword(wrapped: WrappedKey, password: string): Promise<CryptoKey> {
  const wrapping = await deriveKey(password, fromBase64(wrapped.kdf.salt), wrapped.kdf.iterations);
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(wrapped.iv) }, wrapping, fromBase64(wrapped.ct));

  return crypto.subtle.importKey('raw', raw, AES, true, ['encrypt', 'decrypt']);
}
