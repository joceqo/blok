import type { PgPool } from '../db/pool.ts';
import { inTransaction } from './bootstrap.ts';
import { pageBlockText, pageLinkTargets } from './page-search-text.ts';

// Bump when the block projection, tokenizer or weighting changes. Older pages
// immediately use the live projection until the worker replaces their index.
export const lexicalRecipe = 3;
export const lexicalWords = (title: string, body: string) =>
  `setweight(to_tsvector('french',translate(coalesce(${title},''),'’‘ʼ','   ')),'A')
    || to_tsvector('french',translate(coalesce(${body},''),'’‘ʼ','   '))`;

/**
 * How far a word may reach before it stops saying anything about any one page.
 *
 * Measured on a real workspace: "test" sits in 27 of 76 pages, and its ts_rank
 * median equals its minimum — the 27 are tied, so the top five are drawn by
 * lot. BM25 would have weighed that word down by its own commonness; Postgres'
 * ts_rank carries no IDF and weighs a word in a third of the pages like a word
 * in two.
 */
const LEXICAL_REACH = 0.3;

/**
 * Whether the words alone may name a page, or only confirm one the meaning
 * already found. A question carries as far as its NARROWEST word: "test
 * playwright" points somewhere even though "test" does not.
 *
 * @param reaches Pages matched by each word group, among those readable.
 * @param readable How many pages the asker may read.
 */
export const carriesTheQuestion = (reaches: readonly number[], readable: number): boolean =>
  !reaches.length || readable === 0 || Math.min(...reaches) < readable * LEXICAL_REACH;

export async function indexLexicalPage(pool: PgPool): Promise<boolean> {
  return inTransaction(pool, async (db) => {
    // Editors also lock the page before invalidating its projection.
    const { rows } = await db.query<{ id: string }>(
      `
      SELECT p.id FROM page_lexical_state s JOIN pages p ON p.id=s.page_id
      WHERE s.recipe<$1 AND s.retry_at<=now() AND NOT p.deleted AND NOT p.trashed
      ORDER BY s.recipe,s.retry_at,s.page_id LIMIT 1 FOR UPDATE OF p SKIP LOCKED`,
      [lexicalRecipe],
    );
    const page = rows[0]?.id;
    if (!page) return false;
    await db.query('SAVEPOINT projection');
    try {
      await db.query('DELETE FROM page_lexical_blocks WHERE page_id=$1', [page]);
      await db.query(
        `INSERT INTO page_lexical_blocks(page_id,block_id,body,words)
        SELECT p.id,b.block_id,b.body,${lexicalWords("p.metadata->>'title'", 'b.body')}
        FROM pages p LEFT JOIN LATERAL ${pageBlockText} b ON true WHERE p.id=$1`,
        [page],
      );
      await db.query(
        `INSERT INTO page_lexical_blocks(page_id,block_id,linked_page_id,words)
         SELECT p.id,l.block_id,l.target,''::tsvector FROM pages p
         CROSS JOIN LATERAL ${pageLinkTargets} l WHERE p.id=$1`, [page],
      );
      await db.query('DELETE FROM page_lexical_terms WHERE page_id=$1', [page]);
      await db.query(
        `INSERT INTO page_lexical_terms(page_id,term,signatures)
        SELECT $1,term,ARRAY[term] || ARRAY(SELECT DISTINCT overlay(term placing '' from seat for 1)
          FROM generate_series(1,char_length(term)) seat)
        FROM (SELECT DISTINCT unnest(tsvector_to_array(words)) AS term FROM page_lexical_blocks
          WHERE page_id=$1) terms WHERE char_length(term) BETWEEN 4 AND 41 AND term ~ '^[[:alpha:]À-ÖØ-öø-ÿŒœ]+$'`,
        [page],
      );
      await db.query('UPDATE page_lexical_state SET recipe=$2 WHERE page_id=$1', [page, lexicalRecipe]);
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT projection');
      await db.query("UPDATE page_lexical_state SET retry_at=now()+interval '1 minute' WHERE page_id=$1", [
        page,
      ]);
      console.warn(
        JSON.stringify({ event: 'search.lexical_index_retry', code: (error as { code?: string }).code }),
      );
    }
    return true;
  });
}

export function startLexicalWorker(pool: PgPool) {
  let stopped = false;
  let pending: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout>;
  function schedule(delay: number) {
    if (stopped) return;
    timer = setTimeout(() => {
      pending = indexLexicalPage(pool)
        .then((found) => schedule(found ? 10 : 3000))
        .catch(() => {
          console.warn(JSON.stringify({ event: 'search.lexical_index_unavailable' }));
          schedule(3000);
        });
    }, delay);
    timer.unref();
  }
  schedule(0);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}
