/**
 * Les fichiers d'une page privée (images, pièces jointes), chiffrés avant de
 * quitter l'app. Le stockage reçoit un bloc opaque : ni signature d'image, ni
 * type MIME, ni taille d'origine exacte à part celle du bloc.
 *
 * Format : 1 octet de version, 12 octets d'IV, puis AES-256-GCM de
 * [longueur du type sur 2 octets][type][octets du fichier].
 */
export const SEALED_FILE_TYPE = 'application/octet-stream';
const VERSION = 1;

export async function sealFile(file: Blob, key: CryptoKey): Promise<Blob> {
  const type = new TextEncoder().encode(file.type);
  const plain = new Uint8Array(2 + type.length + file.size);
  plain[0] = type.length >> 8;
  plain[1] = type.length & 0xff;
  plain.set(type, 2);
  plain.set(new Uint8Array(await file.arrayBuffer()), 2 + type.length);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));

  return new Blob([new Uint8Array([VERSION]), iv, ct], { type: SEALED_FILE_TYPE });
}

export async function openFile(sealed: Blob, key: CryptoKey): Promise<Blob> {
  const bytes = new Uint8Array(await sealed.arrayBuffer());
  if (bytes[0] !== VERSION) throw new Error('Fichier privé illisible.');
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(1, 13) }, key, bytes.slice(13)));
  const length = (plain[0]! << 8) | plain[1]!;
  const type = new TextDecoder().decode(plain.slice(2, 2 + length));

  return new Blob([plain.slice(2 + length)], { type });
}
