import { describe, expect, it } from 'vitest';

import { contentBlocks, resetSeed } from '../../factories/blok';

/**
 * The shapes below were read from the running tools with `blok_describe`, not
 * guessed. A factory that emits a field the tool does not accept produces a
 * fixture the editor refuses outright — which is how `list` shipped here with
 * EditorJS's `items` instead of Blok's `text` + `style`.
 */
const SCHEMAS: Record<string, { required: string[]; accepted: string[] }> = {
  paragraph: { required: ['text'], accepted: ['text', 'textColor', 'backgroundColor'] },
  header: {
    required: ['text', 'level'],
    accepted: ['text', 'level', 'isToggleable', 'isOpen', 'textColor', 'backgroundColor', 'anchor'],
  },
  list: { required: ['text', 'style'], accepted: ['text', 'style', 'checked', 'start', 'depth'] },
  code: {
    required: ['code', 'language'],
    accepted: ['code', 'language', 'lineNumbers', 'wrapLines', 'showFilename', 'filename'],
  },
  callout: { required: ['emoji'], accepted: ['emoji', 'textColor', 'backgroundColor'] },
  quote: { required: ['text'], accepted: ['text', 'size'] },
  divider: { required: [], accepted: [] },
};

describe('conformité des blocs seedés aux schémas des outils', () => {
  it('fournit tous les champs requis par chaque outil', () => {
    resetSeed(42);

    for (const block of contentBlocks(60)) {
      const schema = SCHEMAS[block.type];
      if (!schema) throw new Error(`type inattendu : ${block.type}`);
      for (const field of schema.required) expect(Object.keys(block.data)).toContain(field);
    }
  });

  it('n’invente aucun champ que l’outil refuserait', () => {
    resetSeed(11);

    for (const block of contentBlocks(60)) {
      const schema = SCHEMAS[block.type]!;
      for (const field of Object.keys(block.data)) expect(schema.accepted).toContain(field);
    }
  });

  it('met le texte d’un callout dans un bloc enfant, pas dans ses données', () => {
    resetSeed(5);
    const callouts = contentBlocks(80).filter((block) => block.type === 'callout');

    expect(callouts.length).toBeGreaterThan(0);
    for (const callout of callouts) {
      // `callout` accepts only an emoji; its prose is a child paragraph, the
      // way the editor itself builds one.
      expect(Object.keys(callout.data)).toEqual(['emoji']);
      expect(callout.children?.[0]?.type).toBe('paragraph');
    }
  });
});
