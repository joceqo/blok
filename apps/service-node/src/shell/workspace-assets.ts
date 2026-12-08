import { Hono } from 'hono';
import type { PgPool } from '../db/pool.ts';
import type { Role } from './page-level.ts';
import { sessionDigest } from './session.ts';
import { loadIndexPages, pageStandings } from './workspace-index.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';

/** The block types the Assets view shows. */
const ASSET_TYPES = ['image', 'video', 'file', 'bookmark'] as const;
export type AssetType = typeof ASSET_TYPES[number];

/** One image, video, file or link, and the page it lives on. */
export interface WorkspaceAsset {
  pageId: string;
  pageTitle: string;
  blockId: string;
  type: AssetType;
  url: string;
  caption?: string;
  /** A link's title, or a file's name. */
  title?: string;
  description?: string;
  /** A link's preview image. */
  image?: string;
  favicon?: string;
  domain?: string;
  mimeType?: string;
}

/** More than a screen can show; the view pages through what the server already ranked. */
const LIMIT = 2000;

interface AssetRow {
  page_id: string; page_title: string; block_id: string; type: AssetType; url: string;
  caption: string | null; title: string | null; description: string | null; image: string | null;
  favicon: string | null; domain: string | null; mime_type: string | null;
}

/**
 * Every asset block on the pages this member can read, most recently edited page first, in
 * page order within a page.
 *
 * Read straight from the content projection, one query for the whole workspace: no document is
 * opened. Only the fields a tile shows leave the database, and an inline `data:` URL is left
 * out — a pasted image saved inline weighs megabytes, and the list would carry every byte of it.
 */
export async function readableAssets(
  client: Pick<PgPool, 'query'>,
  scope: { workspaceId: string; userId: string; role: Role },
): Promise<WorkspaceAsset[]> {
  const pages = await loadIndexPages(client, scope.workspaceId, scope.userId);
  const standing = pageStandings(pages, scope.role);
  const ids = pages.filter((page) => !page.trashed && standing[page.id]).map((page) => page.id);
  if (ids.length === 0) return [];
  const field = (name: string) => `nullif(b->'data'->>'${name}','')`;
  const { rows } = await client.query<AssetRow>(
    `SELECT p.id AS page_id, coalesce(p.metadata->>'title','') AS page_title,
            b->>'id' AS block_id, b->>'type' AS type, b->'data'->>'url' AS url,
            ${field('caption')} AS caption,
            coalesce(${field('title')}, ${field('name')}) AS title,
            ${field('description')} AS description, ${field('image')} AS image,
            ${field('favicon')} AS favicon, ${field('domain')} AS domain, ${field('mimeType')} AS mime_type
     FROM pages p
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(p.content->'blocks')='array' THEN p.content->'blocks' ELSE '[]' END
     ) WITH ORDINALITY AS blocks(b, seat)
     WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) AND NOT p.trashed AND NOT p.deleted
       AND b->>'type' = ANY($3::text[])
       AND coalesce(b->'data'->>'url','') <> '' AND b->'data'->>'url' NOT ILIKE 'data:%'
     ORDER BY p.activity_edited_at DESC NULLS LAST, p.id, seat
     LIMIT ${LIMIT}`,
    [scope.workspaceId, ids, ASSET_TYPES],
  );
  return rows.map((row) => {
    const asset: WorkspaceAsset = {
      pageId: row.page_id, pageTitle: row.page_title, blockId: row.block_id, type: row.type, url: row.url,
    };
    if (row.caption !== null) asset.caption = row.caption;
    if (row.title !== null) asset.title = row.title;
    if (row.description !== null) asset.description = row.description;
    if (row.image !== null) asset.image = row.image;
    if (row.favicon !== null) asset.favicon = row.favicon;
    if (row.domain !== null) asset.domain = row.domain;
    if (row.mime_type !== null) asset.mimeType = row.mime_type;
    return asset;
  });
}

export function createWorkspaceAssets(pool: PgPool) {
  const router = new Hono();
  router.get('/', async (c) => {
    const key = sessionDigest(c);
    if (!key) return c.json({ error: 'Sign in required' }, 401);
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'");
      const { workspace_id, user_id, role } = await readWorkspaceScope(client, key, c.req.param('slug')!, false);
      const assets = await readableAssets(client, { workspaceId: workspace_id, userId: user_id, role });
      await client.query('COMMIT');
      c.header('Cache-Control', 'private, no-store');
      return c.json({ assets });
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof WorkspaceError) return c.json({ error: error.message }, error.status);
      throw error;
    } finally {
      client.release();
    }
  });
  return router;
}
