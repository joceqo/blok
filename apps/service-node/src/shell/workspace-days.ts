import { Hono } from 'hono';
import type { PgPool } from '../db/pool.ts';
import { inTransaction } from './bootstrap.ts';
import { sessionDigest } from './session.ts';
import { loadIndexPages, pageStandings } from './workspace-index.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';

/** Pourquoi une page appartient à un jour du calendrier. */
export type DayReason = 'created' | 'edited' | 'dated' | 'mentioned' | 'row';

export interface DayEntry {
  id: string;
  title: string;
  icon?: string;
  reasons: DayReason[];
  /** La ligne de base datée ce jour-là (une ligne du Journal, par exemple). */
  rowId?: string;
  /** Le nom de la base de cette ligne. */
  base?: string;
  /** Le bloc qui mentionne ce jour avec un @date. */
  blockId?: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 62;

function readRange(from: string | undefined, to: string | undefined, tz: string | undefined) {
  if (!from || !to || !ISO_DAY.test(from) || !ISO_DAY.test(to)) throw new WorkspaceError(400, 'from and to (YYYY-MM-DD) required');
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (!(span >= 0 && span < MAX_DAYS)) throw new WorkspaceError(400, `A range covers 1 to ${MAX_DAYS} days`);
  const zone = tz || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    throw new WorkspaceError(400, 'Unknown time zone');
  }
  return { from, to, zone };
}

const BLOCKS = "jsonb_array_elements(CASE WHEN jsonb_typeof(p.content->'blocks')='array' THEN p.content->'blocks' ELSE '[]'::jsonb END) b";
const LIVE = 'p.workspace_id=$1 AND NOT p.deleted AND NOT p.trashed';
// A stored date value: a day, a day with a time, or a start/end range of
// either (src/shared/database/date-value.ts). Its day is its first ten characters.
const DATE_PART = '\\d{4}-\\d{2}-\\d{2}(T[0-9:.+Z-]+)?';

// Every source names its day in the reader's zone. Mentions are read from the
// saved block JSON, where the @date mark keeps its `datetime` attribute.
// A row's body is its own page (migration 33): writing in it counts for the
// row, shown under the row's name on the page that holds its database.
const DAY_SOURCES = `
  WITH bodies AS (
    SELECT DISTINCT ON (b->'data'->>'pageId') b->'data'->>'pageId' AS body_id, p.id AS host_id, b->>'id' AS row_id, b->'data'->>'title' AS row_title
      FROM pages p CROSS JOIN LATERAL ${BLOCKS}
      WHERE ${LIVE} AND b->>'type'='database-row' AND coalesce(b->'data'->>'pageId','')<>''
      ORDER BY b->'data'->>'pageId', p.id
  )
  SELECT coalesce(o.host_id,p.id) AS id, (p.activity_created_at AT TIME ZONE $4)::date::text AS day, 'created' AS reason, o.row_id AS row_id, NULL AS block_id, o.row_title AS row_title, NULL AS base
    FROM pages p LEFT JOIN bodies o ON o.body_id=p.id WHERE ${LIVE} AND p.activity_created_at IS NOT NULL
  UNION ALL
  SELECT coalesce(o.host_id,p.id), (p.activity_edited_at AT TIME ZONE $4)::date::text, 'edited', o.row_id, NULL, o.row_title, NULL
    FROM pages p LEFT JOIN bodies o ON o.body_id=p.id WHERE ${LIVE} AND p.activity_edited_at IS NOT NULL
  UNION ALL
  SELECT p.id, p.metadata->>'titleDate', 'dated', NULL, NULL, NULL, NULL
    FROM pages p WHERE ${LIVE} AND p.metadata->>'titleDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
  UNION ALL
  SELECT DISTINCT p.id, m.day, 'mentioned', NULL, b->>'id', NULL, NULL
    FROM pages p
    CROSS JOIN LATERAL ${BLOCKS}
    CROSS JOIN LATERAL (SELECT (regexp_matches(b::text, 'datetime=.{0,2}(\\d{4}-\\d{2}-\\d{2})', 'g'))[1] AS day) m
    WHERE ${LIVE}
  UNION ALL
  SELECT DISTINCT p.id, g.day::date::text, 'row', b->>'id', NULL, b->'data'->>'title',
      (SELECT d->'data'->>'title' FROM jsonb_array_elements(p.content->'blocks') d
        WHERE d->>'id'=b->>'parent' AND d->>'type'='database' AND jsonb_typeof(d->'data'->'title')='string' LIMIT 1)
    FROM pages p
    CROSS JOIN LATERAL ${BLOCKS}
    CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(b->'data'->'properties')='object' THEN b->'data'->'properties' ELSE '{}'::jsonb END) v
    CROSS JOIN LATERAL generate_series(($2::text)::date, ($3::text)::date, interval '1 day') g(day)
    WHERE ${LIVE} AND b->>'type'='database-row' AND coalesce(b->'data'->>'template','')<>'true'
      AND v.value ~ '^${DATE_PART}(/${DATE_PART})?$'
      AND g.day::date::text BETWEEN left(v.value,10) AND left(CASE WHEN position('/' in v.value)>0 THEN split_part(v.value,'/',2) ELSE v.value END,10)`;

/**
 * Les pages d'un jour du calendrier : créées, modifiées, datées, celles qui
 * citent ce jour dans un bloc, et les lignes de base datées ce jour-là. Seules
 * les pages que la personne peut ouvrir apparaissent.
 */
export function workspaceDayRoutes(pool: PgPool) {
  const app = new Hono();
  app.get('/api/workspaces/:slug/days', async (c) => {
    const digest = sessionDigest(c);
    if (!digest) throw new WorkspaceError(401, 'Sign in required');
    const range = readRange(c.req.query('from'), c.req.query('to'), c.req.query('tz'));
    const days = await inTransaction(pool, async (db) => {
      const scope = await readWorkspaceScope(db, digest, c.req.param('slug'), false);
      const pages = await loadIndexPages(db, scope.workspace_id, scope.user_id);
      const access = pageStandings(pages, scope.role);
      const meta = new Map(pages.map((page) => [page.id, page.metadata as Record<string, unknown>]));
      const { rows } = await db.query<{ id: string; day: string; reason: DayReason; row_id: string | null; block_id: string | null; row_title: string | null; base: string | null }>(
        `SELECT * FROM (${DAY_SOURCES}) s WHERE s.day BETWEEN $2::text AND $3::text ORDER BY s.day, s.id`,
        [scope.workspace_id, range.from, range.to, range.zone],
      );
      const out: Record<string, DayEntry[]> = {};
      for (const row of rows) {
        if (!access[row.id]) continue;
        const entries = (out[row.day] ??= []);
        const key = (entry: DayEntry) => entry.id === row.id && entry.rowId === (row.row_id ?? undefined) && entry.blockId === (row.block_id ?? undefined);
        let entry = entries.find(key);
        if (!entry) {
          const metadata = meta.get(row.id) ?? {};
          entry = {
            id: row.id,
            title: row.row_title || String(metadata.title ?? ''),
            ...(typeof metadata.icon === 'string' ? { icon: metadata.icon } : {}),
            reasons: [],
            ...(row.row_id ? { rowId: row.row_id } : {}),
            ...(row.block_id ? { blockId: row.block_id } : {}),
          };
          entries.push(entry);
        }
        if (row.base) entry.base = row.base;
        if (!entry.reasons.includes(row.reason)) entry.reasons.push(row.reason);
      }
      return out;
    });
    return c.json({ days });
  });
  return app;
}
