import type { PgPool } from '../db/pool.ts';

/**
 * Une page privée telle que le serveur la garde : l'enveloppe chiffrée par
 * l'app, et un titre neutre. Le serveur n'a jamais la clé ; ni la recherche,
 * ni les embeddings, ni la sauvegarde n'ont de texte à lire.
 */
export interface SealedEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  iv: string;
  ct: string;
}

export const SEALED_TITLE = 'Page privée';

export function isEnvelope(value: unknown): value is SealedEnvelope {
  const sealed = value as Partial<SealedEnvelope> | null;

  return sealed?.v === 1 && sealed.alg === 'AES-256-GCM' && typeof sealed.iv === 'string' && typeof sealed.ct === 'string'
    && Object.keys(sealed).length === 4;
}

/** Remplace le contenu par l'enveloppe. Rend false si la page n'existe pas. */
export async function sealPageContent(pool: PgPool, id: string, sealed: unknown): Promise<boolean> {
  if (!isEnvelope(sealed)) throw new Error('A sealed page takes only an AES-256-GCM envelope');
  const { rowCount } = await pool.query(
    `UPDATE pages SET content=jsonb_build_object('sealed',$2::jsonb),
       metadata=(metadata - 'icon') || jsonb_build_object('title',$3::text,'sealed',true),
       version=version+1
     WHERE id=$1 AND NOT deleted`,
    [id, JSON.stringify(sealed), SEALED_TITLE],
  );

  return rowCount === 1;
}

export interface UnlockedPage {
  title: string;
  blocks: unknown[];
}

/** Durée pendant laquelle l'assistant peut lire une page ouverte dans l'app. */
export const UNLOCKED_TTL = 15 * 60_000;

/**
 * Les pages privées que l'app a déverrouillées. En mémoire seulement : rien
 * n'est écrit sur disque, et tout disparaît au redémarrage du serveur.
 */
export class UnlockedPages {
  private readonly pages = new Map<string, { page: UnlockedPage; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  put(id: string, page: UnlockedPage, ttl = UNLOCKED_TTL): void {
    this.pages.set(id, { page, until: this.now() + ttl });
  }

  get(id: string): UnlockedPage | undefined {
    const entry = this.pages.get(id);
    if (entry && entry.until > this.now()) return entry.page;
    this.pages.delete(id);
    return undefined;
  }

  drop(id: string): void {
    this.pages.delete(id);
  }
}

export const unlockedPages = new UnlockedPages();
