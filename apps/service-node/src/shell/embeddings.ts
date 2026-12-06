import { redactAiSecrets } from './ai-egress.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { PgPool } from '../db/pool.ts';
import { openAiKey } from './ai-crypto.ts';
import { inTransaction } from './bootstrap.ts';
import { AiError, provider } from './hosted-ai.ts';
import { chunkBlocks, type BlockText } from './page-chunks.ts';
import { pageBlockText } from './page-search-text.ts';
import { readWorkspaceScope } from './workspace-scope.ts';

import { recordAiUsage } from './ai-usage.ts';

const MODEL = 'text-embedding-3-small';
/**
 * The recipe, not just the model: the version moves whenever the text sent to the model changes,
 * because a page built the old way answers questions the new way would answer differently.
 * v2 reads a row's columns by name, carries each chunk's trail and section, and names a cited page.
 */

// v3 records which other pages supplied titles and only embeds workspace-visible ancestor names.
// v4 ignores cached display fields in a page-link block. Only the resolved target supplies a title.
export const PROJECTION = MODEL + ':1536:v4';
const PROFILE = PROJECTION;
const compatibleProfiles = [PROFILE, MODEL + ':1536:v3', MODEL + ':1536:v2'];
const BATCH_SIZE = 32;
// Calibrated for this model on French workspace questions. Rank alone always returns a neighbour.
const MIN_COSINE_SIMILARITY = 0.4;
const enabledKey = "k.scope='workspace' AND k.embeddings_enabled AND k.encrypted_key IS NOT NULL";
interface Key {
  user_id?: string;
  workspace_id: string;
  encrypted_key: Buffer;
}
type Stage = 'query' | 'index';
type Embed = (key: Key, inputs: string[], signal: AbortSignal, stage: Stage) => Promise<number[][]>;

export function createEmbeddings(master: Buffer, fetcher: typeof fetch = fetch, usagePool?: PgPool): Embed {
  return async (key, inputs, signal, stage) => {
    const started = Date.now();
    try {
      const secret = openAiKey(master, 'workspace:' + key.workspace_id, key.encrypted_key);
      const result = await provider(
        fetcher,
        secret,
        'embeddings',
        { model: MODEL, dimensions: 1536, input: inputs.map(redactAiSecrets), encoding_format: 'float' },
        signal,
      );
      if (!Array.isArray(result.data) || result.data.length !== inputs.length)
        throw new Error('Incomplete embeddings');
      const vectors: number[][] = [];
      for (const item of result.data) {
        if (
          !Number.isInteger(item?.index) ||
          item.index < 0 ||
          item.index >= inputs.length ||
          vectors[item.index] ||
          !Array.isArray(item.embedding) ||
          item.embedding.length !== 1536 ||
          !item.embedding.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) ||
          !item.embedding.some((n: number) => n !== 0)
        )
          throw new Error('Invalid embedding');
        vectors[item.index] = item.embedding;
      }
      const tokens =
        result.usage && typeof result.usage === 'object' && 'total_tokens' in result.usage
          ? result.usage.total_tokens
          : undefined;
      console.info(
        JSON.stringify({
          event: 'embedding.' + stage,
          model: MODEL,
          outcome: 'ok',
          inputs: inputs.length,
          ms: Date.now() - started,
          ...(Number.isSafeInteger(tokens) && { tokens }),
        }),
      );
      if (usagePool) await recordAiUsage(usagePool, key.workspace_id, key.user_id ?? '', stage, result.usage, MODEL);
      return vectors;
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: 'embedding.' + stage,
          model: MODEL,
          outcome: 'failed',
          ms: Date.now() - started,
          ...(error instanceof AiError && { status: error.status }),
        }),
      );
      throw error;
    }
  };
}

export async function indexNextPage(pool: PgPool, embed: Embed, signal: AbortSignal) {
  const lease = randomUUID();
  const claimed = await pool.query<Key & { page_id: string }>(
    `
    WITH candidate AS (
      SELECT j.page_id,p.workspace_id,k.encrypted_key FROM page_embedding_jobs j
      JOIN pages p ON p.id=j.page_id JOIN ai_credentials k ON k.owner_id=p.workspace_id AND ${enabledKey}
      WHERE j.due_at<=now() AND NOT p.trashed AND NOT p.deleted
      ORDER BY j.due_at,j.page_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED
    ) UPDATE page_embedding_jobs j SET lease=$1,due_at=now()+interval '2 minutes'
      FROM candidate c WHERE j.page_id=c.page_id RETURNING c.*`,
    [lease],
  );
  const job = claimed.rows[0];
  if (!job) return false;
  try {
    // One snapshot for the page and the trail of pages above it.
    const { rows, above, titleSources } = await inTransaction(pool, async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const blocks = await db.query<
        BlockText & { title: string; label: string | null; parentId: string | null; ord: string }
      >(
      `
      SELECT parts.block_id AS "blockId",coalesce(parts.body,'') AS body,coalesce(p.metadata->>'title','') AS title,
        parts.block_type AS type,parts.label,parts.parent_id AS "parentId",coalesce(parts.ord,0) AS ord
      FROM pages p LEFT JOIN LATERAL ${pageBlockText} parts ON true
      WHERE p.id=$1 AND NOT p.trashed AND NOT p.deleted ORDER BY parts.ord`,
      [job.page_id],
    );
    // The trail of pages above this one. A passage says far more when it knows it sits under
    // "Ressources humaines" than when it only knows its own page.
    const trail = await db.query<{ id: string; title: string }>(
      `WITH RECURSIVE trail(id,parent,title,depth) AS (
        SELECT p.id,p.metadata->>'parentId',coalesce(p.metadata->>'title',''),0 FROM pages p WHERE p.id=$1 AND p.workspace_id=$2
        UNION ALL
        SELECT p.id,p.metadata->>'parentId',coalesce(p.metadata->>'title',''),trail.depth+1
          FROM pages p JOIN trail ON p.id=trail.parent AND trail.depth<8 WHERE NOT p.deleted AND NOT p.trashed AND p.workspace_id=$2
      ) SELECT id,title FROM trail ORDER BY depth DESC`,
      [job.page_id,job.workspace_id],
      );

      // A page link holds an id and nothing else, so a page citing "Procédure de départ" kept no
      // trace of that phrase. Name the cited page — but only when every reader of this page can
      // read it too. Each reader is a member of the workspace (readWorkspaceScope requires it),
      // and a page whose visibility resolves to `workspace` is readable by every member. A private
      // page is not: its title must never travel inside someone else's chunk, which is the same
      // line the editor draws when PageLink falls back to its `no-access` state.
      const links = await db.query<{ blockId: string | null; ord: string; target: string }>(
        `SELECT b->>'id' AS "blockId", ord, b->'data'->>'pageId' AS target
         FROM pages p, jsonb_array_elements(CASE WHEN jsonb_typeof(p.content->'blocks')='array'
           THEN p.content->'blocks' ELSE '[]' END) WITH ORDINALITY AS blocks(b,ord)
         WHERE p.id=$1 AND coalesce(b->'data'->>'pageId','')<>''`,
        [job.page_id],
      );
      // A child can be workspace-visible even if its parent is private. Apply the
      // same workspace-wide title rule to both breadcrumbs and page links.
      const candidates = [...new Set([
        ...links.rows.map(link => link.target),
        ...trail.rows.filter(row => row.id !== job.page_id).map(row => row.id),
      ])];
      const named = candidates.length
        ? await db.query<{ id: string; title: string }>(
            // Visibility is inherited, so walk up to the nearest page that states one.
            `WITH RECURSIVE up(root,parent,visibility,depth) AS (
              SELECT p.id,p.metadata->>'parentId',p.visibility,0 FROM pages p
                WHERE p.id=ANY($1::text[]) AND p.workspace_id=$2 AND NOT p.trashed AND NOT p.deleted
              UNION ALL
              SELECT u.root,p.metadata->>'parentId',p.visibility,u.depth+1 FROM up u
                JOIN pages p ON p.id=u.parent AND p.workspace_id=$2 AND NOT p.deleted AND NOT p.trashed
                WHERE u.visibility='inherit' AND u.depth<63
            ) SELECT DISTINCT ON (up.root) up.root AS id, coalesce(t.metadata->>'title','') AS title
              FROM up JOIN pages t ON t.id=up.root
              WHERE up.visibility='workspace' ORDER BY up.root, up.depth`,
            [candidates, job.workspace_id],
          )
        : { rows: [] };
      const titles = new Map(named.rows.map((row) => [row.id, row.title.trim()]));
      const cited = links.rows.flatMap((link) => {
        const title = titles.get(link.target) ?? '';

        return title === '' ? [] : [{ ...link, body: title, type: 'page-link', title: '', label: null, parentId: null }];
      });

      return {
        rows: [...blocks.rows, ...cited].sort((a, b) => Number(a.ord) - Number(b.ord)),
        above: trail.rows.filter(row => row.id === job.page_id || titles.has(row.id)),
        titleSources: [...titles.keys()].filter(id => id !== job.page_id),
      };
    });
    // A row names the database that holds it, as AFFiNE's `additional.databaseName` does.
    const named = new Map(
      rows.flatMap((row) => (row.label === null || row.blockId === null ? [] : [[row.blockId, row.label] as const])),
    );
    const chunks = chunkBlocks(
      rows.map((row) => ({ ...row, parentName: named.get(row.parentId ?? '') ?? null })),
      above.map((row) => row.title.trim().slice(0, 200)),
    );
    const title = rows[0]?.title.trim().slice(0, 500) ?? '';
    if (!chunks.length && title) chunks.push({ index: 0, text: title, blockIds: [], context: '' });
    // The context is embedded with the chunk and stored apart from it: the vector knows where the
    // passage comes from, the reader is still shown the words that were written.
    const inputs = chunks.map((chunk) =>
      redactAiSecrets(chunk.context && chunk.context !== chunk.text ? chunk.context + '\n' + chunk.text : chunk.text),
    );
    // The fingerprint of what was sent, so a page is re-read without being re-paid for. Editing
    // one paragraph of a long page changes one passage; everything else is word for word what the
    // model already answered. Renaming an ancestor does change them all — the trail is in the
    // text — and that is the honest price of the trail being there.
    const prints = inputs.map((input) => createHash('sha256').update(input).digest('base64'));
    // These recipes used the same encoder. Only reuse a vector when the exact input digest matches.
    const { rows: kept } = await pool.query<{ digest: string; vec: string }>(
      `SELECT DISTINCT ON (digest) digest, embedding::text AS vec FROM page_chunks
       WHERE page_id=$1 AND model=ANY($2::text[]) AND embedding IS NOT NULL AND digest=ANY($3::text[])`,
      [job.page_id, compatibleProfiles, prints],
    );
    const known = new Map(kept.map((row) => [row.digest, row.vec]));
    const vectors: (number[] | string)[] = Array.from(prints, (print) => known.get(print) ?? '');
    const missing = prints.flatMap((print, index) => (known.has(print) ? [] : [index]));
    for (let start = 0; start < missing.length; start += BATCH_SIZE) {
      signal.throwIfAborted();
      // A new projection, purge, credential removal or expired lease supersedes the job.
      const valid = await pool.query(
        `UPDATE page_embedding_jobs j SET due_at=now()+interval '2 minutes'
        WHERE j.page_id=$1 AND j.lease=$2 AND EXISTS (SELECT FROM ai_credentials k
          WHERE k.owner_id=$3 AND ${enabledKey} AND k.encrypted_key=$4)`,
        [job.page_id, lease, job.workspace_id, job.encrypted_key],
      );
      if (!valid.rowCount) return true;
      const batch = missing.slice(start, start + BATCH_SIZE);
      const fresh = await embed(job, batch.map((index) => inputs[index] ?? ''), signal, 'index');
      batch.forEach((index, seat) => {
        vectors[index] = fresh[seat] ?? [];
      });
    }
    await inTransaction(pool, async (db) => {
      // Lock in the same order as the page trigger. Never publish a stale worker's result.
      const page = await db.query(
        'SELECT version FROM pages WHERE id=$1 AND NOT trashed AND NOT deleted FOR SHARE',
        [job.page_id],
      );
      if (!page.rowCount) return;
      const done = await db.query(
        `UPDATE page_embedding_jobs SET due_at=NULL,lease=NULL,attempts=0,model=$5,title_sources=$6
        WHERE page_id=$1 AND lease=$2 AND EXISTS(SELECT FROM ai_credentials k WHERE k.owner_id=$3 AND ${enabledKey} AND k.encrypted_key=$4)`,
        [job.page_id, lease, job.workspace_id, job.encrypted_key, PROFILE, titleSources],
      );
      if (!done.rowCount) return;
      await db.query('DELETE FROM page_chunks WHERE page_id=$1 AND model=ANY($2::text[])', [job.page_id, compatibleProfiles]);
      for (let start = 0; start < chunks.length; start += BATCH_SIZE) {
        const records = chunks.slice(start, start + BATCH_SIZE).map((chunk) => ({
          id: randomUUID(),
          idx: chunk.index,
          body: chunk.text,
          blocks: chunk.blockIds,
          print: prints[chunk.index] ?? '',
          vec: typeof vectors[chunk.index] === 'string' ? vectors[chunk.index] : JSON.stringify(vectors[chunk.index]),
        }));
        await db.query(
          `INSERT INTO page_chunks(id,page_id,workspace_id,chunk_index,text,block_ids,embedding,model,page_version,digest)
          SELECT id,$1,$2,idx,body,blocks,vec::vector,$3,$4,print FROM
          jsonb_to_recordset($5) AS x(id text,idx int,body text,blocks text[],vec text,print text)`,
          [job.page_id, job.workspace_id, PROFILE, page.rows[0].version, JSON.stringify(records)],
        );
      }
    });
  } catch (error) {
    await pool.query(
      `UPDATE page_embedding_jobs SET lease=NULL, attempts=attempts+1,
      due_at=now()+ interval '30 seconds' * power(2,least(attempts,7)) WHERE page_id=$1 AND lease=$2`,
      [job.page_id, lease],
    );
    throw error;
  }
  return true;
}

export function startEmbeddingWorker(pool: PgPool, embed: Embed) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let pending: Promise<void> = Promise.resolve();
  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      pending = indexNextPage(pool, embed, controller.signal)
        .then((found) => {
          if (!controller.signal.aborted) schedule(found ? 100 : 3000);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            console.warn(JSON.stringify({ event: 'embedding.retry', reason: 'index_failed' }));
            schedule(3000);
          }
        });
    }, delay);
    timer.unref();
  };
  schedule(0);
  return async () => {
    controller.abort();
    clearTimeout(timer);
    await pending;
  };
}

export async function embedQuestion(
  pool: PgPool,
  embed: Embed,
  session: string,
  slug: string,
  question: string,
  signal: AbortSignal,
) {
  const key = await inTransaction(pool, async (db) => {
    const scope = await readWorkspaceScope(db, session, slug, false);
    const result = await db.query<Key>(
      `SELECT k.owner_id AS workspace_id,k.encrypted_key FROM ai_credentials k
      WHERE k.owner_id=$1 AND ${enabledKey} AND EXISTS(SELECT FROM page_chunks c WHERE c.workspace_id=$1 AND c.model=$2)`,
      [scope.workspace_id, PROFILE],
    );
    if (!result.rows[0]) return;
    const rate = await db.query(
      `INSERT INTO email_rate_limits(key,count) VALUES($1,1)
      ON CONFLICT(key) DO UPDATE SET count=CASE WHEN email_rate_limits.window_start<now()-interval '1 minute' THEN 1 ELSE email_rate_limits.count+1 END,
        window_start=CASE WHEN email_rate_limits.window_start<now()-interval '1 minute' THEN now() ELSE email_rate_limits.window_start END RETURNING count`,
      ['embedding:' + scope.user_id],
    );
    if (rate.rows[0].count <= 30) return {...result.rows[0],user_id:scope.user_id};
  });
  if (!key) return;
  const [vector] = await embed(
    key,
    [question],
    AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    'query',
  );
  return { workspace: key.workspace_id, vector: JSON.stringify(vector) };
}

export interface SearchHit {
  contextPageIds?: string[];
  id: string;
  title: string;
  excerpt: string;
  blockId: string | null;
}
export async function semanticHits(
  db: PoolClient,
  workspace: string,
  ids: string[],
  vector: string,
  limit: number,
) {
  // Also check the caller's current access to the pages that supplied titles.
  // The source page can stay readable after one of those other pages changes.
  return (
    await db.query<SearchHit>(
      `WITH hits AS (
    SELECT DISTINCT ON (p.id) p.id,coalesce(p.metadata->>'title','') AS title,left(c.text,800) AS excerpt,
      j.title_sources AS "contextPageIds",c.block_ids[1] AS "blockId", c.embedding <=> $3::vector AS distance
      FROM pages p JOIN page_chunks c ON c.page_id=p.id AND c.workspace_id=p.workspace_id
      JOIN page_embedding_jobs j ON j.page_id=p.id AND j.due_at IS NULL
      JOIN ai_credentials k ON k.owner_id=p.workspace_id AND ${enabledKey}
      WHERE p.workspace_id=$1 AND p.id=ANY($2::text[]) AND NOT p.deleted AND NOT p.trashed
        AND (cardinality(j.title_sources)=0 OR j.title_sources <@ $2::text[])
        AND c.model=$4 AND c.embedding IS NOT NULL AND c.page_version=p.version
      ORDER BY p.id,distance,c.chunk_index
    ) SELECT id,title,excerpt,"blockId","contextPageIds" FROM hits WHERE distance <= $6 ORDER BY distance,id LIMIT $5`,
      [workspace, ids, vector, PROFILE, limit, 1 - MIN_COSINE_SIMILARITY],
    )
  ).rows;
}

/**
 * Reciprocal rank fusion.
 *
 * On a page both paths found, the two rows carry different knowledge: the
 * lexical one knows WHERE to point — the block whose words matched — and the
 * semantic one knows WHAT answers, a whole passage rather than a headline
 * stitched around keywords. Keeping the lexical row whole threw the passage
 * away and handed the model a string of titles.
 */
export function mergeHits(words: SearchHit[], semantic: SearchHit[], limit: number) {
  const hits = new Map<string, { source: SearchHit; score: number }>();
  const scored = (id: string, index: number) => (hits.get(id)?.score ?? 0) + 1 / (61 + index);
  words.forEach((source, index) => hits.set(source.id, { source, score: scored(source.id, index) }));
  semantic.forEach((source, index) => {
    const held = hits.get(source.id)?.source;
    // A lexical row with dependencies matched a link's label, so its block
    // holds the link, not the passage now being quoted: keep the chunk's own.
    const linked = !!held?.contextPageIds?.length;
    hits.set(source.id, {
      score: scored(source.id, index),
      // Access is rechecked against these later, so a merge keeps both sets.
      source: !held ? source : { ...source,
        blockId: (linked ? source.blockId : held.blockId) ?? source.blockId,
        contextPageIds: [...new Set([...(held.contextPageIds ?? []), ...(source.contextPageIds ?? [])])],
      },
    });
  });
  return [...hits.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((hit) => hit.source);
}
