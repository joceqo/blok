import {readWorkspaceDatabases} from './workspace-databases.ts';
import {DatabaseInputError} from './database-reader.ts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { PoolClient } from 'pg';
import type { PgPool } from '../db/pool.ts';
import { requestIdOf } from '../middleware/observe.ts';
import { sessionDigest } from './session.ts';
import { searchTerms } from './fuzzy-search.ts';
import { carriesTheQuestion, lexicalWords, lexicalRecipe } from './lexical-index.ts';
import { pageBlockText, pageLinkTargets } from './page-search-text.ts';
import { loadIndexPages, pageStandings, type IndexPage } from './workspace-index.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';
import type { Role } from './page-level.ts';

import { embedQuestion, mergeHits, semanticHits, type SearchHit, type createEmbeddings } from './embeddings.ts';

/**
 * The question's words, each widened to its spelling variants. The reach
 * measurement must ask the index the very same thing the search asks, so both
 * build their word groups here.
 */
const wordGroups = (groups: string, prefix: string) => `word_groups AS MATERIALIZED (
          SELECT literal, to_tsquery('simple', concat_ws(' | ',literal::text,
            (SELECT string_agg(quote_literal(spelling),' | ') FROM unnest(variants) spelling))) AS expanded
          FROM jsonb_to_recordset(${groups}::jsonb) AS g(term text,variants text[])
          CROSS JOIN LATERAL (SELECT to_tsquery('simple', quote_literal(term) ||
            CASE WHEN ${prefix} THEN ':*' ELSE '' END) AS literal) exact_query
        )`;

/** A hit as both transports send it: absent keys rather than nulls and empty arrays. */
export const citedSources = (sources: readonly SearchHit[]) =>
  sources.map(({ blockId, contextPageIds, ...source }) => ({
    ...source,
    ...(blockId == null ? {} : { blockId }),
    ...(contextPageIds?.length ? { contextPageIds } : {}),
  }));

export interface WorkspaceSearchInput {
  workspaceId: string;
  userId: string;
  role: Role;
  question: string;
  /** The command palette wants many short hits; a question wants the best five. */
  palette: boolean;
  /** Overrides the default of 40 for the palette and 5 for a question. */
  limit?: number;
  /** The question's vector, started before this call so the lexical pass does not wait on it. */
  asking?: Promise<Awaited<ReturnType<typeof embedQuestion>> | undefined>;
  log?: (line: Record<string, unknown>) => void;
}

/**
 * One workspace search, inside a transaction the caller owns. Both transports
 * run this: the chat/palette route and the MCP `blok_search` tool, so an agent
 * ranks pages exactly as the product does.
 */
export async function searchWorkspacePages(client: PoolClient, input: WorkspaceSearchInput): Promise<{
  sources: SearchHit[]; scoped: number; wordsDone: number; vectorReady: number;
}> {
    const rows = await loadIndexPages(client, input.workspaceId, input.userId);
    const standing = pageStandings(rows, input.role);
    const ids = rows.filter(row => !row.trashed && standing[row.id]).map(row => row.id);
    // One row per block, so the best-ranked block of a page becomes the citation. The LEFT JOIN
    // keeps a page whose title alone matches, and a block with no id simply cites nothing.
    const scoped = performance.now();
    const groups = await searchTerms(client,ids,input.question);
    const hasVariants = groups.some(group=>group.variants.length>0);
    const coverage = groups.length>1 || hasVariants
      ? `CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE m.words @@ g.expanded) AS covered,
            count(*) FILTER(WHERE m.words @@ g.literal) AS exact FROM word_groups g OFFSET 0) score`
      : 'CROSS JOIN (SELECT 1 AS covered,1 AS exact) score';
    const result = await client.query<SearchHit & {approximate:boolean}>(`
      WITH ${wordGroups('$3','$4')}, terms AS (
        SELECT string_agg(expanded::text,' | ')::tsquery AS q FROM word_groups
      ), readable AS MATERIALIZED (
        SELECT p.id,coalesce(p.metadata->>'title','') AS title,coalesce(s.recipe=$6,false) AS ready,
          coalesce(p.metadata->>'summary','') AS summary
        FROM pages p LEFT JOIN page_lexical_state s ON s.page_id=p.id
        WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) AND NOT p.trashed AND NOT p.deleted
      ), links AS (
        SELECT r.id,r.title,b.block_id,b.linked_page_id AS target
        FROM page_lexical_blocks b JOIN readable r ON r.id=b.page_id
        WHERE r.ready AND b.linked_page_id IS NOT NULL
        UNION ALL
        SELECT r.id,r.title,l.block_id,l.target FROM readable r JOIN pages p ON p.id=r.id
        CROSS JOIN LATERAL ${pageLinkTargets} l WHERE NOT r.ready
      ), matches AS (
        SELECT r.id,r.title,b.block_id,b.body,b.words,q,NULL::text AS dependency FROM readable r
          JOIN page_lexical_blocks b ON b.page_id=r.id CROSS JOIN terms
          WHERE r.ready AND b.words @@ q
        UNION ALL
        SELECT r.id,r.title,parts.block_id,parts.body,w.words,q,NULL::text AS dependency FROM readable r
          JOIN pages p ON p.id=r.id LEFT JOIN LATERAL ${pageBlockText} parts ON true CROSS JOIN terms
          CROSS JOIN LATERAL (SELECT ${lexicalWords('r.title','parts.body')} AS words OFFSET 0) w
          WHERE NOT r.ready AND w.words @@ q
        UNION ALL
        SELECT l.id,l.title,l.block_id,'Lien vers ' || t.title,w.words,q,t.id AS dependency
        FROM links l JOIN readable t ON t.id=l.target CROSS JOIN terms
        CROSS JOIN LATERAL (SELECT ${lexicalWords('l.title','t.title')} AS words OFFSET 0) w
        WHERE t.title<>'' AND w.words @@ q
        UNION ALL
        -- The line an agent wrote about the page (migration 38). Few and short: read live, no index.
        SELECT r.id,r.title,NULL,r.summary,w.words,q,NULL FROM readable r CROSS JOIN terms
        CROSS JOIN LATERAL (SELECT ${lexicalWords('r.title','r.summary')} AS words OFFSET 0) w
        WHERE r.summary<>'' AND w.words @@ q
      ), hits AS (
        SELECT DISTINCT ON (id) id,title,block_id,body,q,dependency,covered,exact,ts_rank(words,q) AS rank
          FROM matches m ${coverage}
          ORDER BY id,covered DESC,exact DESC,rank DESC,block_id NULLS LAST
      )
      SELECT id,title,block_id AS "blockId",covered>exact AS approximate,
        CASE WHEN dependency IS NOT NULL THEN ARRAY[dependency] ELSE ARRAY[]::text[] END AS "contextPageIds",
        left(ts_headline('french',coalesce(body,title),q,'MaxWords=45,MinWords=12,StartSel="",StopSel=""'),800) AS excerpt
        FROM hits ORDER BY covered DESC,exact DESC,rank DESC,id LIMIT $5`,
      [input.workspaceId, ids, JSON.stringify(groups), input.palette, input.limit ?? (input.palette ? 40 : 5), lexicalRecipe]);
    let sources:SearchHit[] = result.rows.map(({approximate,...hit})=>
      approximate ? {...hit,match:'fuzzy'} : hit);
    const wordsDone = performance.now();
    const queryVector = await input.asking;
    const vectorReady = performance.now();
    if (queryVector?.workspace === input.workspaceId) {
      await client.query('SAVEPOINT semantic');
      try {
        const hits = await semanticHits(client,input.workspaceId,ids,queryVector.vector,input.limit ?? 5,queryVector.provider);
        // How much of what the asker can read each word touches. A word in a
        // third of their pages ranks them all alike, so the words may only
        // confirm a page the meaning already found — never carry one in.
        const reach = await client.query<{pages:number}>(
          `WITH ${wordGroups('$2','$3')}
           SELECT count(DISTINCT b.page_id)::int AS pages FROM word_groups g
           JOIN page_lexical_blocks b ON b.words @@ g.expanded
           WHERE b.page_id=ANY($1::text[]) GROUP BY g.expanded`,
          [ids, JSON.stringify(groups), input.palette]);
        const carries = carriesTheQuestion(reach.rows.map(row => row.pages), ids.length);
        const witnessed = carries ? sources : sources.filter(source => hits.some(hit => hit.id === source.id));
        sources = mergeHits(witnessed,hits,input.limit ?? 5);
        input.log?.({event:'search.hybrid',lexical:result.rowCount,semantic:hits.length,returned:sources.length,...(carries ? {} : {wordsTooWide:true})});
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT semantic');
        input.log?.({event:'search.fallback',reason:'vector_query_failed'});
      }
    }

  return { sources, scoped, wordsDone, vectorReady };
}

export function createWorkspaceSearch(pool: PgPool, embed?: ReturnType<typeof createEmbeddings>) {
  const router = new Hono();
  // The reply can arrive seconds after retrieval. Only load the requested pages
  // and their ancestors, using the same inherited grants as workspace search.
  router.post('/access', bodyLimit({maxSize: 16384}), async c => {
    const token = sessionDigest(c);
    if (!token) return c.json({error:'Sign in required'}, 401);
    const body = await c.req.json().catch(() => null);
    const ids: unknown = body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 64 ||
        !ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 512)) {
      return c.json({error:'Pages invalides'}, 400);
    }
    const db = await pool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const scope = await readWorkspaceScope(db, token, c.req.param('slug')!, false);
      const {rows} = await db.query<IndexPage>(`WITH RECURSIVE tree(id,parent) AS (
        SELECT id,metadata->>'parentId' FROM pages
        WHERE workspace_id=$1 AND id=ANY($2::text[]) AND NOT deleted
        UNION
        SELECT p.id,p.metadata->>'parentId' FROM pages p JOIN tree t ON p.id=t.parent
        WHERE p.workspace_id=$1 AND NOT p.deleted
      )
      SELECT t.id,jsonb_build_object('parentId',t.parent) AS metadata,p.trashed,p.visibility,
             s.level AS share,false AS shared
      FROM tree t JOIN pages p ON p.id=t.id
      LEFT JOIN page_shares s ON s.page_id=t.id AND s.user_id=$3`, [scope.workspace_id, ids, scope.user_id]);
      const access = pageStandings(rows, scope.role);
      const requested = new Set(ids);
      const readable = rows.filter(row => requested.has(row.id) && !row.trashed && access[row.id]).map(row => row.id);
      await db.query('COMMIT');
      c.header('Cache-Control','private, no-store');
      return c.json({readable});
    } catch (error) {
      await db.query('ROLLBACK');
      if (error instanceof WorkspaceError) return c.json({error:error.message}, error.status);
      throw error;
    } finally { db.release(); }
  });
  router.post('/databases', bodyLimit({maxSize:16384}), async c => {
    const token=sessionDigest(c);
    if (!token) return c.json({error:'Sign in required'},401);
    const input=await c.req.json().catch(()=>null);
    if (input?.action!=='list' && input?.action!=='query') return c.json({error:'Action inconnue'},400);
    const db=await pool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const scope=await readWorkspaceScope(db,token,c.req.param('slug')!,false);
      const result=await readWorkspaceDatabases(db,scope.workspace_id,scope.user_id,scope.role,input.action,input);
      await db.query('COMMIT');
      return c.json(result);
    } catch (e) {
      await db.query('ROLLBACK');
      if (e instanceof WorkspaceError) return c.json({error:e.message},e.status);
      if (e instanceof DatabaseInputError) return c.json({error:e.message},400);
      throw e;
    } finally {db.release();}
  });
  router.post('/', bodyLimit({ maxSize: 8192, onError: c => c.json({ error: 'Question trop longue' }, 413) }), async c => {
    const key = sessionDigest(c);
    if (!key) return c.json({ error: 'Sign in required' }, 401);
    const body = await c.req.json().catch(() => null);
    const question = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!question || question.length > 1200) return c.json({ error: 'La recherche accepte entre 1 et 1 200 caractères.' }, 400);
    const started = performance.now();
    const palette = body?.mode === 'palette';
    // Started, not awaited: turning the question into a vector is a round trip to the provider,
    // and the lexical pass needs none of it. Run side by side, a question costs the slower of the
    // two instead of their sum. The vector is only needed once the readable pages are known.
    const asking = !palette && embed ? embedQuestion(pool,embed,key,c.req.param('slug')!,question,c.req.raw.signal)
      .catch(error => {
        if (c.req.raw.signal.aborted) throw error;
        // A missing or unavailable provider leaves the lexical path available.
        return undefined;
      }) : undefined;
    // An abort is re-thrown above, and the real await is further down. Should the request fail
    // before then — a refused scope, a closed connection — that rejection would be unobserved.
    asking?.catch(() => undefined);
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'");
      const { workspace_id, user_id, role } = await readWorkspaceScope(client, key, c.req.param('slug')!, false);
      const found = await searchWorkspacePages(client, {workspaceId:workspace_id,userId:user_id,role,question,palette,
        ...(asking !== undefined && {asking}),log:line=>console.info(JSON.stringify({...line,request:requestIdOf(c)}))});
      const {sources,scoped,wordsDone,vectorReady}=found;
      await client.query('COMMIT');
      const ended = performance.now();
      c.header('Server-Timing', [
        ['access', scoped-started], ['lexical', wordsDone-scoped],
        ['embedding_wait', vectorReady-wordsDone], ['fusion_commit', ended-vectorReady], ['retrieval', ended-started],
      ].map(([stage,ms])=>stage+';dur='+Number(ms).toFixed(1)).join(', '));
      c.header('Cache-Control','private, no-store');
      return c.json({ sources: citedSources(sources) });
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
