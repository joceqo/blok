import { describe, expect, it } from 'vitest';

import { defaultBlockTools } from '../../../src/tools';
import { contentBlocks, resetSeed } from '../../factories/blok';

/**
 * The content factories exist so a seeded page looks like something someone
 * wrote, instead of twenty identical paragraphs.
 */
describe('fabriques de blocs de contenu', () => {
  it('ne produit que des types que le registre connaît', () => {
    resetSeed(42);
    const known = Object.keys(defaultBlockTools);

    // A typo in a type ("headers") would pass every other assertion here and
    // render nothing at all, so this is the one that earns its place.
    for (const block of contentBlocks(30)) expect(known).toContain(block.type);
  });

  it('rend la même page pour une graine donnée', () => {
    resetSeed(42);
    const first = contentBlocks(12);
    resetSeed(42);
    const second = contentBlocks(12);

    expect(second).toEqual(first);
  });

  it('mélange les types au lieu d’empiler des paragraphes', () => {
    resetSeed(9);
    const kinds = new Set(contentBlocks(30).map((block) => block.type));

    expect(kinds.size).toBeGreaterThanOrEqual(4);
  });

  it('donne aux titres un niveau que l’outil accepte', () => {
    resetSeed(4);
    const headers = contentBlocks(40).filter((block) => block.type === 'header');

    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) {
      const level = (header.data as { level?: number }).level;
      expect(level).toBeGreaterThanOrEqual(1);
      expect(level).toBeLessThanOrEqual(6);
    }
  });

  it('donne aux listes un style que l’outil accepte', () => {
    resetSeed(6);
    const lists = contentBlocks(40).filter((block) => block.type === 'list');

    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) {
      expect(['unordered', 'ordered', 'checklist']).toContain((list.data as { style?: string }).style);
    }
  });

  it('rend exactement le nombre de blocs demandé, avec des ids distincts', () => {
    resetSeed(8);
    const blocks = contentBlocks(17);

    expect(blocks).toHaveLength(17);
    expect(new Set(blocks.map((block) => block.id)).size).toBe(17);
  });
});
