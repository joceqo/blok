import { Hono } from 'hono';
import type { PgPool } from '../db/pool.ts';
import type { Role } from './page-level.ts';
import { sessionDigest } from './session.ts';
import { loadIndexPages, pageStandings } from './workspace-index.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';
import { mediaOrigin } from './asset-storage.ts';
import { documentAccess } from './room-tickets.ts';
import { blokTicket } from '../tickets/hmac.ts';

/** The block types the Assets view shows. */
const ASSET_TYPES = ['image', 'video', 'file', 'bookmark'] as const;
/** `link`: a link written in a page's text, not a block of its own. */
export type AssetType = typeof ASSET_TYPES[number] | 'link';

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
const LINK_LIMIT = 1000;
/** How long a fetched preview holds, and how long a site that gave none is left alone. */
const PREVIEW_TTL = "CASE WHEN ok THEN interval '7 days' ELSE interval '1 day' END";

interface AssetRow {
  page_id: string; page_title: string; block_id: string; type: AssetType; url: string; edited: Date | null; seat: string;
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
            p.activity_edited_at AS edited, seat,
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
  const { rows: links } = await client.query<AssetRow>(
    `SELECT l.*, lp.description, lp.image, lp.favicon, lp.domain AS preview_domain, NULL AS caption, NULL AS mime_type
     FROM (
       SELECT DISTINCT ON (s->'marks'->'link'->>'href')
              p.id AS page_id, coalesce(p.metadata->>'title','') AS page_title, b->>'id' AS block_id,
              'link' AS type, s->'marks'->'link'->>'href' AS url, nullif(btrim(s->>'text'),'') AS title,
              p.activity_edited_at AS edited, seat
       FROM pages p
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(p.content->'blocks')='array' THEN p.content->'blocks' ELSE '[]' END
       ) WITH ORDINALITY AS blocks(b, seat)
       -- Every rich-text segment of the block, wherever its data keeps it, that carries a link.
       CROSS JOIN LATERAL jsonb_path_query(coalesce(b->'data','{}'::jsonb),
         'strict $.** ? (@.marks.link.href.type() == "string")') WITH ORDINALITY AS segments(s, n)
       WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) AND NOT p.trashed AND NOT p.deleted
         AND s->'marks'->'link'->>'href' ~* '^https?://'
       ORDER BY s->'marks'->'link'->>'href', p.activity_edited_at DESC NULLS LAST, p.id, seat, n
     ) l
     LEFT JOIN link_previews lp ON lp.url=l.url AND lp.ok
     ORDER BY l.edited DESC NULLS LAST, l.page_id, l.seat
     LIMIT ${LINK_LIMIT}`,
    [scope.workspaceId, ids],
  );
  // One ranking for both: most recently edited page first, page order within a page.
  const ranked = [...rows, ...links].sort((a, b) =>
    (b.edited?.getTime() ?? -Infinity) - (a.edited?.getTime() ?? -Infinity)
    || (a.page_id < b.page_id ? -1 : a.page_id > b.page_id ? 1 : 0)
    || Number(a.seat) - Number(b.seat));
  return ranked.map((row) => {
    if (row.type === 'link') {
      const domain = (row as AssetRow & { preview_domain: string | null }).preview_domain ?? hostOf(row.url);
      const link: WorkspaceAsset = { pageId: row.page_id, pageTitle: row.page_title, blockId: row.block_id, type: 'link', url: row.url };
      if (row.title !== null) link.title = row.title;
      if (row.description !== null) link.description = row.description;
      if (row.image !== null) link.image = row.image;
      if (row.favicon !== null) link.favicon = row.favicon;
      if (domain !== undefined) link.domain = domain;
      return link;
    }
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

const hostOf = (link: string): string | undefined => {
  try { return new URL(link).hostname; } catch { return undefined; }
};

/** What a link's card shows. Empty when the site gave nothing. */
export interface LinkPreview { title?: string; description?: string; image?: string; favicon?: string; domain?: string }

/**
 * A link's preview, fetched once and kept: a preview depends on the URL alone. `fetchPreview`
 * answers null when the site gave none; that is kept too, a shorter while, so a site that blocks
 * robots is not asked again on every visit to the gallery.
 */
export async function linkPreview(
  client: Pick<PgPool, 'query'>,
  link: string,
  fetchPreview: (link: string) => Promise<LinkPreview | null>,
): Promise<LinkPreview> {
  const keep = (row: Record<string, string | null>): LinkPreview =>
    Object.fromEntries(['title', 'description', 'image', 'favicon', 'domain']
      .filter((key) => row[key] !== null && row[key] !== undefined).map((key) => [key, row[key]]));
  const { rows: [cached] } = await client.query<{ ok: boolean } & Record<string, string | null>>(
    `SELECT ok,title,description,image,favicon,domain FROM link_previews WHERE url=$1 AND fetched_at > now() - ${PREVIEW_TTL}`,
    [link],
  );
  if (cached) return cached.ok ? keep(cached) : {};
  const fetched = await fetchPreview(link);
  await client.query(
    `INSERT INTO link_previews(url,ok,title,description,image,favicon,domain,fetched_at) VALUES($1,$2,$3,$4,$5,$6,$7,now())
     ON CONFLICT (url) DO UPDATE SET ok=EXCLUDED.ok,title=EXCLUDED.title,description=EXCLUDED.description,
       image=EXCLUDED.image,favicon=EXCLUDED.favicon,domain=EXCLUDED.domain,fetched_at=EXCLUDED.fetched_at`,
    [link, fetched !== null, fetched?.title ?? null, fetched?.description ?? null, fetched?.image ?? null,
      fetched?.favicon ?? null, fetched?.domain ?? null],
  );
  return fetched === null ? {} : keep({ ...fetched } as Record<string, string | null>);
}

/** What the media server's unfurl answers: the same contract the editors read. */
interface Unfurled {
  success?: 0 | 1;
  meta?: { title?: string; description?: string; image?: { url?: string }; favicon?: string; domain?: string };
}

/**
 * Ask the media server for a link's card, with a pass for a page the member can read: the same
 * route and the same outbound guard as a link pasted in the editor. Null when the site gave none.
 */
const unfurlThroughMedia = (mediaHost: string, secret: string, session: string, page: string) =>
  async (link: string): Promise<LinkPreview | null> => {
    const ticket = blokTicket(secret, { user: session, doc: page, write: false, ttlSeconds: 60 });
    const response = await fetch(`${mediaHost}/unfurl?url=${encodeURIComponent(link)}`, {
      headers: {
        Authorization: 'Bearer ' + ticket,
        Origin: new URL(process.env.PUBLIC_URL || 'http://localhost:8080').origin,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Media unfurl answered ${response.status}`);
    const body = (await response.json()) as Unfurled;
    if (body.success !== 1 || body.meta === undefined) return null;
    const { title, description, image, favicon, domain } = body.meta;
    const preview: LinkPreview = {};
    if (title) preview.title = title;
    if (description) preview.description = description;
    if (image?.url) preview.image = image.url;
    if (favicon) preview.favicon = favicon;
    if (domain) preview.domain = domain;
    return preview;
  };

export function createWorkspaceAssets(pool: PgPool, secret = process.env.TICKET_SECRET ?? '', mediaHost = mediaOrigin) {
  const router = new Hono();
  // A link's card for the gallery, fetched once for everyone (link_previews).
  router.get('/preview', async (c) => {
    const key = sessionDigest(c);
    if (!key) return c.json({ error: 'Sign in required' }, 401);
    const link = c.req.query('url') ?? '';
    const page = c.req.query('page') ?? '';
    if (!/^https?:\/\//i.test(link) || link.length > 2048 || !page) return c.json({ error: 'A link and its page are required' }, 400);
    if (!secret) return c.json({ error: 'Link previews unavailable' }, 503);
    let workspace: string;
    const client = await pool.connect();
    try {
      workspace = (await readWorkspaceScope(client, key, c.req.param('slug')!, false)).workspace_id;
    } catch (error) {
      if (error instanceof WorkspaceError) return c.json({ error: error.message }, error.status);
      throw error;
    } finally {
      client.release();
    }
    try {
      const access = await documentAccess(pool, key, page);
      if (!access.read || access.workspace !== workspace) return c.json({ error: 'Page unavailable' }, 403);
      c.header('Cache-Control', 'private, max-age=3600');
      return c.json(await linkPreview(pool, link, unfurlThroughMedia(mediaHost, secret, key, page)));
    } catch {
      // The site or the media server failed: nothing is cached, the next visit asks again.
      return c.json({ error: 'Preview unavailable' }, 502);
    }
  });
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
