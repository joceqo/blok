import type { PgPool } from '../db/pool.ts';
import type { Role } from './page-level.ts';
import { pageBlockText } from './page-search-text.ts';
import { loadIndexPages, pageStandings } from './workspace-index.ts';

const MEDIA_TYPES = ['image', 'video', 'file'];
const STORED_FILE = /\/files\/([A-Za-z0-9._-]+)$/;
/** Addresses that lived only in the window that saved them: the bytes never reached the server. */
const TEMPORARY = /^(blob|filesystem|file):/i;
const LIMIT = 500;
const SNIPPET = 200;

/**
 * A media block that can no longer be shown, and what the page says around it, so a person can
 * tell what it was before deciding to remove it.
 *
 * - `temporary`: saved with a `blob:`/`file:` address. The bytes never left the window that
 *   pasted them; nothing can bring them back.
 * - `unregistered`: names a `/files/…` file this workspace has no record of, so the server
 *   refuses it.
 */
export interface LostAsset {
  pageId: string;
  pageTitle: string;
  blockId: string;
  type: string;
  reason: 'temporary' | 'unregistered';
  url: string;
  fileName?: string;
  alt?: string;
  caption?: string;
  /** Width × height in pixels, when the image recorded them. */
  size?: string;
  /** The nearest heading above it. */
  section?: string;
  /** The text of the block that holds it: a toggle, a column, a callout. */
  parent?: string;
  /** The nearest text before and after it. */
  before?: string;
  after?: string;
}

interface MediaRow {
  page_id: string; page_title: string; block_id: string; type: string; ord: string; url: string;
  parent_id: string | null; file_name: string | null; alt: string | null; caption: string | null;
  width: string | null; height: string | null; stored: boolean;
}
interface TextRow { page_id: string; block_id: string | null; ord: string; body: string; block_type: string }

const clip = (value: string) => {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET ? flat.slice(0, SNIPPET - 1) + '…' : flat;
};

export async function lostAssets(
  client: Pick<PgPool, 'query'>,
  scope: { workspaceId: string; userId: string; role: Role },
): Promise<{ lost: LostAsset[]; truncated: boolean }> {
  const pages = await loadIndexPages(client, scope.workspaceId, scope.userId);
  const standing = pageStandings(pages, scope.role);
  const ids = pages.filter((page) => !page.trashed && standing[page.id]).map((page) => page.id);
  if (ids.length === 0) return { lost: [], truncated: false };
  const field = (name: string) => `nullif(b->'data'->>'${name}','')`;
  const { rows } = await client.query<MediaRow>(
    `SELECT p.id AS page_id, coalesce(p.metadata->>'title','') AS page_title, b->>'id' AS block_id,
            b->>'type' AS type, ord, b->'data'->>'url' AS url, b->>'parent' AS parent_id,
            coalesce(${field('fileName')}, ${field('name')}) AS file_name, ${field('alt')} AS alt,
            ${field('caption')} AS caption, ${field('naturalWidth')} AS width, ${field('naturalHeight')} AS height,
            EXISTS (SELECT 1 FROM assets a WHERE a.workspace_id=p.workspace_id
                    AND a.name = substring(b->'data'->>'url' from '/files/([A-Za-z0-9._-]+)$')) AS stored
     FROM pages p
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(p.content->'blocks')='array' THEN p.content->'blocks' ELSE '[]' END
     ) WITH ORDINALITY AS blocks(b, ord)
     WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) AND NOT p.trashed AND NOT p.deleted
       AND b->>'type' = ANY($3::text[])
       AND (b->'data'->>'url' ~* '^(blob|filesystem|file):' OR b->'data'->>'url' ~ '/files/[A-Za-z0-9._-]+$')
     ORDER BY p.activity_edited_at DESC NULLS LAST, p.id, ord`,
    [scope.workspaceId, ids, MEDIA_TYPES],
  );
  const broken = rows.filter((row) => TEMPORARY.test(row.url) || (STORED_FILE.test(row.url) && !row.stored));
  const truncated = broken.length > LIMIT;
  const kept = broken.slice(0, LIMIT);
  if (kept.length === 0) return { lost: [], truncated };

  // The words around each one, read only on the pages that hold one.
  const { rows: texts } = await client.query<TextRow>(
    `SELECT p.id AS page_id, t.block_id, t.ord, t.body, t.block_type
     FROM pages p CROSS JOIN LATERAL ${pageBlockText} t
     WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) ORDER BY p.id, t.ord`,
    [scope.workspaceId, [...new Set(kept.map((row) => row.page_id))]],
  );
  const byPage = new Map<string, TextRow[]>();
  for (const row of texts) byPage.set(row.page_id, [...(byPage.get(row.page_id) ?? []), row]);

  const lost = kept.map((row) => {
    // A neighbouring image speaks only its file name: the words around come from the text.
    const words = (byPage.get(row.page_id) ?? []).filter((w) => !MEDIA_TYPES.includes(w.block_type));
    const at = Number(row.ord);
    const above = words.filter((w) => Number(w.ord) < at);
    const asset: LostAsset = {
      pageId: row.page_id, pageTitle: row.page_title, blockId: row.block_id, type: row.type,
      reason: TEMPORARY.test(row.url) ? 'temporary' : 'unregistered', url: row.url,
    };
    const facts: Partial<LostAsset> = {
      fileName: row.file_name ?? undefined, alt: row.alt ?? undefined, caption: row.caption ?? undefined,
      size: row.width && row.height ? `${row.width}×${row.height}` : undefined,
      section: above.filter((w) => w.block_type === 'header').at(-1)?.body,
      parent: words.find((w) => row.parent_id !== null && w.block_id === row.parent_id)?.body,
      // Right under its heading, the text before it is the heading: say it once.
      before: above.at(-1)?.block_type === 'header' ? undefined : above.at(-1)?.body,
      after: words.find((w) => Number(w.ord) > at)?.body,
    };
    for (const [key, value] of Object.entries(facts)) {
      if (value !== undefined) (asset as unknown as Record<string, string>)[key] = clip(value);
    }
    return asset;
  });
  return { lost, truncated };
}
