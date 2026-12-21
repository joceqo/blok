import type { PoolClient } from 'pg';

/**
 * One line that says what a page is, so an agent picks the right page without opening it.
 *
 * The index keeps two keys (migration 38, apps/service/schema.sql): `summary`, written on purpose
 * by an agent, and `excerpt`, derived from the page's opening on every write of the document.
 * Callers see one line and who wrote it.
 */
export const maxPageSummaryLength = 160;

export interface PageSummary { summary?: string; summaryBy?: 'agent' | 'auto' }

/** Whitespace folded to single spaces. Undefined when it is not one line of 160 characters at most. */
export function pageSummaryLine(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const line = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if ([...line].length <= maxPageSummaryLength && !/[\p{Cc}\p{Cs}]/u.test(line)) return line;
}

export function readPageSummary(metadata: Record<string, unknown>): PageSummary {
  if (typeof metadata.summary === 'string' && metadata.summary) return {summary: metadata.summary, summaryBy: 'agent'};
  if (typeof metadata.excerpt === 'string' && metadata.excerpt) return {summary: metadata.excerpt, summaryBy: 'auto'};
  return {};
}

/** Index metadata as an agent reads it: the line and its author instead of the two stored keys. */
export function withPageSummary<T extends Record<string, unknown>>(metadata: T): Omit<T, 'summary' | 'excerpt'> & PageSummary {
  const {summary: _written, excerpt: _derived, ...rest} = metadata;
  return {...rest, ...readPageSummary(metadata)};
}

/** The summaries of the given pages, by id. The caller has already checked they are readable. */
export async function pageSummaries(db: Pick<PoolClient, 'query'>, workspaceId: string, ids: readonly string[]) {
  if (!ids.length) return new Map<string, PageSummary>();
  const {rows} = await db.query<{id: string; metadata: Record<string, unknown>}>(
    'SELECT id,metadata FROM pages WHERE workspace_id=$1 AND id=ANY($2::text[])', [workspaceId, ids]);
  return new Map(rows.map(row => [row.id, readPageSummary(row.metadata)]));
}
