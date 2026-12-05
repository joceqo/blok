import { describe, expect, it } from 'vitest';
import { mergeHits, type SearchHit } from './embeddings.ts';
import { carriesTheQuestion } from './lexical-index.ts';

const hit = (over: Partial<SearchHit> & Pick<SearchHit, 'id'>): SearchHit =>
  ({ title: 'Tester une modification', excerpt: '', blockId: null, ...over });

describe('mergeHits', () => {
  it('cites the literal block but quotes the passage that carries the meaning', () => {
    // The two paths find the same page. The lexical one knows WHERE to point —
    // the block whose words matched. The semantic one knows WHAT answers — a
    // whole passage, not a headline stitched around keywords. Keeping the
    // lexical row whole threw the passage away, and the model was handed a
    // string of titles instead of the text that held the answer.
    const lexical = hit({ id: 'page-1', excerpt: 'test répond à la question ? Une régression, Calcul · Vitest', blockId: 'block-42' });
    const semantic = hit({ id: 'page-1', excerpt: 'Partir du symptôme : test/unit/ couvre des comportements isolés.' });

    const [merged] = mergeHits([lexical], [semantic], 5);

    expect(merged.excerpt).toBe('Partir du symptôme : test/unit/ couvre des comportements isolés.');
    expect(merged.blockId).toBe('block-42');
  });

  it('keeps the semantic citation when the lexical hit has no block to point at', () => {
    const lexical = hit({ id: 'page-1', excerpt: 'un surlignage', blockId: null });
    const semantic = hit({ id: 'page-1', excerpt: 'le passage entier', blockId: 'block-7' });

    expect(mergeHits([lexical], [semantic], 5)[0].blockId).toBe('block-7');
  });

  it('leaves a page found by one path alone', () => {
    const only = hit({ id: 'page-2', excerpt: 'seule voie', blockId: 'block-1' });

    expect(mergeHits([only], [], 5)).toEqual([only]);
    expect(mergeHits([], [only], 5)).toEqual([only]);
  });

  it('ranks a page found by both paths above one found by a single path', () => {
    const shared = hit({ id: 'shared' });
    const lexicalOnly = hit({ id: 'lexical-only' });
    const semanticOnly = hit({ id: 'semantic-only' });

    const order = mergeHits([lexicalOnly, shared], [shared, semanticOnly], 3).map(source => source.id);

    expect(order[0]).toBe('shared');
  });
});

describe('carriesTheQuestion', () => {
  // Measured on a real 76-page workspace: "test" reaches 27 pages (36%), and
  // its ts_rank median equals its minimum — the 27 are tied, so a top-5 is
  // drawn by lot. "widget" reaches 18%, "sprint" 8%, "vitest" 3%.
  it('refuses a word that reaches a third of the workspace', () => {
    expect(carriesTheQuestion([27], 76)).toBe(false);
  });

  it('accepts a word narrow enough to point somewhere', () => {
    expect(carriesTheQuestion([14], 76)).toBe(true);
    expect(carriesTheQuestion([2], 76)).toBe(true);
  });

  it('accepts the question when its narrowest word is narrow, however wide the others are', () => {
    // "test playwright": one common word, one rare. The rare one carries it.
    expect(carriesTheQuestion([27, 4], 76)).toBe(true);
  });

  it('refuses a word reaching every page, and accepts one reaching a single page', () => {
    expect(carriesTheQuestion([76], 76)).toBe(false);
    expect(carriesTheQuestion([1], 76)).toBe(true);
  });

  it('stands aside when there is nothing to weigh', () => {
    // No readable page, or a question the tokenizer kept nothing from: the
    // rule must not be the thing that empties a search.
    expect(carriesTheQuestion([], 76)).toBe(true);
    expect(carriesTheQuestion([3], 0)).toBe(true);
  });
});
