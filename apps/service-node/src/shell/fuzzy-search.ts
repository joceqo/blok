import type { PoolClient } from 'pg';
import { lexicalRecipe } from './lexical-index.ts';

// Candidate signatures generate a superset; this check rejects e.g. moving a
// letter across several positions. Count adjacent transposition as one edit.
export function oneEditApart(left: string, right: string): boolean {
  const a = Array.from(left),
    b = Array.from(right);
  if (a.length > b.length) return oneEditApart(right, left);
  if (b.length - a.length > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i).join('') === b.slice(i + 1).join('');
  if (i === a.length) return false;
  if (a.slice(i + 1).join('') === b.slice(i + 1).join('')) return true;
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2).join('') === b.slice(i + 2).join('');
}

export async function searchTerms(db: PoolClient, ids: string[], question: string) {
  const input = await db.query<{ term: string }>(
    `SELECT term FROM unnest(tsvector_to_array(
    to_tsvector('french',translate($1,'’‘ʼ','   ')))) term
    WHERE cardinality(ts_lexize('french_stem',term))>0`,
    [question],
  );
  const groups = input.rows.map(({ term }) => ({ term, variants: [] as string[] }));
  // References and numerical queries keep their literal spelling.
  if (!ids.length || /[\d@/#_]/u.test(question)) return groups;
  const queries = groups.map((group) => group.term).filter((term) => /^\p{L}{5,40}$/u.test(term));
  if (!queries.length || queries.length > 6) return groups;
  const variants = (term: string) => {
    const letters = Array.from(term);
    return [
      term,
      ...letters.map((_, i) =>
        letters
          .slice(0, i)
          .concat(letters.slice(i + 1))
          .join(''),
      ),
    ];
  };
  const keys = [...new Set(queries.flatMap(variants))];
  const { rows } = await db.query<{ term: string }>(
    `SELECT DISTINCT t.term FROM page_lexical_terms t
    JOIN page_lexical_state s ON s.page_id=t.page_id
    WHERE t.page_id=ANY($1::text[]) AND s.recipe=$2 AND t.signatures && $3::text[]
    LIMIT 129`,
    [ids, lexicalRecipe, keys],
  );
  if (rows.length > 128) return groups;
  for (const group of groups) {
    if (queries.includes(group.term)) {
      group.variants = rows.filter((row) => oneEditApart(group.term, row.term)).map((row) => row.term);
    }
  }
  return groups;
}
