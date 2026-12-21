import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { removeAssetFile, writeSealedFile } from './asset-storage.ts';
import type { PgPool } from '../db/pool.ts';
import { inTransaction } from './bootstrap.ts';
import { documentAccess } from './room-tickets.ts';
import { sessionDigest } from './session.ts';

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

// Le titre et l'icône d'une page privée restent en clair, dans la barre latérale et l'en-tête :
// seul le contenu est chiffré.
/** Le plus gros fichier chiffré qu'une page privée accepte. */
export const SEALED_FILE_LIMIT = 10 << 20;

/** La clé de l'espace chiffrée par le mot de passe de secours : illisible sans lui. */
export interface RecoveryKey {
  v: 1;
  kdf: { alg: 'PBKDF2-SHA256'; salt: string; iterations: number };
  iv: string;
  ct: string;
}

export function isRecoveryKey(value: unknown): value is RecoveryKey {
  const key = value as Partial<RecoveryKey> | null;

  return key?.v === 1 && key.kdf?.alg === 'PBKDF2-SHA256' && typeof key.kdf.salt === 'string'
    && Number.isInteger(key.kdf.iterations) && typeof key.iv === 'string' && typeof key.ct === 'string';
}

export function isEnvelope(value: unknown): value is SealedEnvelope {
  const sealed = value as Partial<SealedEnvelope> | null;

  return sealed?.v === 1 && sealed.alg === 'AES-256-GCM' && typeof sealed.iv === 'string' && typeof sealed.ct === 'string'
    && Object.keys(sealed).length === 4;
}

/** Un lien qu'une page privée déclare : son bloc et la page visée, sans le texte autour. */
export interface SealedLink { block: string; target: string }
const LINK_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_SEALED_LINKS = 2000;
export function isSealedLinks(value: unknown): value is SealedLink[] {
  return Array.isArray(value) && value.length <= MAX_SEALED_LINKS && value.every((link) =>
    typeof link === 'object' && link !== null && Object.keys(link).length === 2
    && typeof (link as SealedLink).block === 'string' && LINK_ID.test((link as SealedLink).block)
    && typeof (link as SealedLink).target === 'string' && LINK_ID.test((link as SealedLink).target));
}

/**
 * Remplace le contenu par l'enveloppe. Rend false si la page n'existe pas. `links` : les pages vers
 * lesquelles elle pointe, que l'app déclare en clair comme le titre et l'icône, pour les rétroliens.
 */
export async function sealPageContent(pool: PgPool, id: string, sealed: unknown, recovery?: unknown, links?: unknown): Promise<boolean> {
  if (!isEnvelope(sealed)) throw new Error('A sealed page takes only an AES-256-GCM envelope');
  if (recovery !== undefined && !isRecoveryKey(recovery)) throw new Error('Invalid recovery key');
  if (links !== undefined && !isSealedLinks(links)) throw new Error('Invalid links');
  return inTransaction(pool, async (db) => {
    const { rowCount } = await db.query(
      `UPDATE pages SET content=jsonb_strip_nulls(jsonb_build_object('sealed',$2::jsonb,'recovery',$3::jsonb,'links',$4::jsonb)),
         metadata=(metadata - 'summary' - 'excerpt') || jsonb_build_object('sealed',true),
         version=version+1
       WHERE id=$1 AND NOT deleted`,
      [id, JSON.stringify(sealed), recovery === undefined ? null : JSON.stringify(recovery), links === undefined ? null : JSON.stringify(links)],
    );
    // The workers would reindex later; the plain text must not wait for them.
    await db.query('DELETE FROM page_lexical_blocks WHERE page_id=$1', [id]);
    await db.query('DELETE FROM page_lexical_terms WHERE page_id=$1', [id]);
    if ((await db.query("SELECT to_regclass('page_chunks') AS t")).rows[0]?.t) {
      await db.query('DELETE FROM page_chunks WHERE page_id=$1', [id]);
    }

    return rowCount === 1;
  });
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

  /** L'instant où la page se referme pour l'assistant, si elle est ouverte. */
  deadline(id: string): number | undefined {
    return this.get(id) ? this.pages.get(id)?.until : undefined;
  }

  /** Ramène la fermeture à `until` au plus tard : écrire ne prolonge pas la fenêtre. */
  limit(id: string, until: number): void {
    const entry = this.pages.get(id);
    if (entry) entry.until = Math.min(entry.until, until);
  }
}

export const unlockedPages = new UnlockedPages();

type Purger = (id: string) => Promise<void>;

/**
 * Les routes de l'app pour ses pages privées. Le serveur ne fait que garder et
 * rendre l'enveloppe : chiffrer et déchiffrer se passe dans l'app.
 */
export function sealedPageRoutes(pool: PgPool, purgeRoom: Purger, unlocked: UnlockedPages = unlockedPages) {
  const app = new Hono();
  const access = async (c: Context, write: boolean) => {
    const digest = sessionDigest(c);
    if (!digest) throw new HTTPException(401, { message: 'Sign in required' });
    const { slug, id } = c.req.param() as { slug: string; id: string };
    const allowed = await documentAccess(pool, digest, id, slug);
    if (write ? !allowed.write : !allowed.read) throw new HTTPException(403, { message: 'Page unavailable' });
    return id;
  };
  const sealedContent = async (id: string) =>
    (await pool.query<{ content: { sealed: SealedEnvelope; recovery?: RecoveryKey } }>(
      "SELECT content FROM pages WHERE id=$1 AND NOT deleted AND jsonb_typeof(content)='object' AND content ? 'sealed'", [id],
    )).rows[0]?.content;

  app.put('/api/workspaces/:slug/pages/:id/sealed', async (c) => {
    const id = await access(c, true);
    const body = await c.req.json<{ sealed?: unknown; recovery?: unknown; links?: unknown }>().catch(() => ({}) as { sealed?: unknown; recovery?: unknown; links?: unknown });
    if (!isEnvelope(body.sealed)) throw new HTTPException(400, { message: 'Envelope required' });
    if (body.recovery !== undefined && !isRecoveryKey(body.recovery)) throw new HTTPException(400, { message: 'Invalid recovery key' });
    if (body.links !== undefined && !isSealedLinks(body.links)) throw new HTTPException(400, { message: 'Invalid links' });
    if (!(await sealPageContent(pool, id, body.sealed, body.recovery, body.links))) throw new HTTPException(404, { message: 'Page not found' });
    // The room journal still holds the plain history: it goes too.
    await purgeRoom(id);
    unlocked.drop(id);
    return c.body(null, 204);
  });
  // Un fichier joint à une page privée, que l'app a chiffré avant l'envoi : le serveur ne voit qu'un bloc opaque.
  app.post('/api/workspaces/:slug/pages/:id/files', bodyLimit({ maxSize: SEALED_FILE_LIMIT, onError: (c) => c.json({ error: 'File too large' }, 413) }), async (c) => {
    const id = await access(c, true);
    const { rows: [page] } = await pool.query<{ workspace_id: string }>(
      "SELECT workspace_id FROM pages WHERE id=$1 AND NOT deleted AND jsonb_typeof(content)='object' AND content ? 'sealed'", [id]);
    if (!page) throw new HTTPException(409, { message: 'Not a private page' });
    const bytes = Buffer.from(await c.req.arrayBuffer());
    if (bytes.length === 0) throw new HTTPException(400, { message: 'File required' });
    const name = await writeSealedFile(bytes);
    try {
      await pool.query('INSERT INTO assets(name,workspace_id) VALUES($1,$2)', [name, page.workspace_id]);
    } catch (error) {
      await removeAssetFile(name);
      throw error;
    }
    return c.json({ url: '/files/' + name }, 201);
  });
  app.get('/api/workspaces/:slug/pages/:id/sealed', async (c) => {
    const content = await sealedContent(await access(c, false));
    if (!content) throw new HTTPException(404, { message: 'Not a private page' });
    return c.json(content);
  });
  app.put('/api/workspaces/:slug/pages/:id/unlocked', async (c) => {
    const id = await access(c, false);
    if (!(await sealedContent(id))) throw new HTTPException(409, { message: 'Not a private page' });
    const body = await c.req.json<Partial<UnlockedPage>>().catch(() => ({}) as Partial<UnlockedPage>);
    if (typeof body.title !== 'string' || !Array.isArray(body.blocks)) throw new HTTPException(400, { message: 'Title and blocks required' });
    unlocked.put(id, { title: body.title, blocks: body.blocks });
    return c.body(null, 204);
  });
  app.delete('/api/workspaces/:slug/pages/:id/unlocked', async (c) => {
    unlocked.drop(await access(c, false));
    return c.body(null, 204);
  });
  return app;
}
