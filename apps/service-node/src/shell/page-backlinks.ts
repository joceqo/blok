import { Hono } from 'hono';
import type { PoolClient } from 'pg';
import type { PgPool } from '../db/pool.ts';
import { lexicalRecipe } from './lexical-index.ts';
import type { Role } from './page-level.ts';
import { pageLinkTargets } from './page-search-text.ts';
import { sessionDigest } from './session.ts';
import { loadIndexPages, pageStandings } from './workspace-index.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';

/** A page that links to another: where to open it, and how many of its blocks name the page. */
export interface Backlink { page: string; title: string; icon?: string; block: string; mentions: number }

/**
 * The pages that link to `target`, among those the reader may read: by a `page-link` block, by a
 * mention in their text, or by a link a private page declared. Never the text around a link.
 * Null when the reader may not read `target` itself.
 */
export async function pageBacklinks(client: Pick<PoolClient, 'query'>, scope: { workspaceId: string; userId: string; role: Role }, target: string): Promise<Backlink[] | null> {
  const rows = await loadIndexPages(client, scope.workspaceId, scope.userId);
  const standing = pageStandings(rows, scope.role);
  if (!standing[target]) return null;
  const readable = rows.filter((row) => !row.trashed && standing[row.id]).map((row) => row.id);
  const { rows: found } = await client.query<{ page: string; title: string | null; icon: string | null; block: string; mentions: number }>(`
    WITH readable AS MATERIALIZED (
      SELECT p.id,p.metadata,coalesce(s.recipe=$4,false) AS ready FROM pages p
      LEFT JOIN page_lexical_state s ON s.page_id=p.id
      WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) AND NOT p.trashed AND NOT p.deleted AND p.id<>$3
    ), links AS (
      SELECT r.id,b.block_id FROM page_lexical_blocks b JOIN readable r ON r.id=b.page_id
      WHERE r.ready AND b.linked_page_id=$3
      UNION ALL
      SELECT r.id,l.block_id FROM readable r JOIN pages p ON p.id=r.id
      CROSS JOIN LATERAL ${pageLinkTargets} l WHERE NOT r.ready AND l.target=$3
    )
    SELECT l.id AS page,r.metadata->>'title' AS title,r.metadata->>'icon' AS icon,
      min(l.block_id) AS block,count(*)::int AS mentions
    FROM links l JOIN readable r ON r.id=l.id
    GROUP BY l.id,r.metadata->>'title',r.metadata->>'icon'
    ORDER BY lower(coalesce(r.metadata->>'title','')),l.id`,
  [scope.workspaceId, readable, target, lexicalRecipe]);
  return found.map(({ page, title, icon, block, mentions }) => ({ page, title: title ?? '', ...(icon ? { icon } : {}), block, mentions }));
}

/** GET /api/workspaces/:slug/pages/:id/backlinks, for a signed-in reader of the page. */
export function pageBacklinkRoutes(pool: PgPool) {
  const router = new Hono();
  router.get('/api/workspaces/:slug/pages/:id/backlinks', async (c) => {
    const key = sessionDigest(c);
    if (!key) return c.json({ error: 'Sign in required' }, 401);
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { workspace_id, user_id, role } = await readWorkspaceScope(client, key, c.req.param('slug'), false);
      const backlinks = await pageBacklinks(client, { workspaceId: workspace_id, userId: user_id, role }, c.req.param('id'));
      await client.query('COMMIT');
      if (!backlinks) return c.json({ error: 'Page unavailable' }, 403);
      c.header('Cache-Control', 'private, no-store');
      return c.json({ backlinks });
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
