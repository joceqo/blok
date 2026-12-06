import { describe, expect, it } from 'vitest';
import { buildLanguagePickerItems } from '../../../../src/tools/code/language-picker';
import { MIND_ELIXIR_LANGUAGE } from '../../../../src/tools/code/constants';

const items = (over: Partial<Parameters<typeof buildLanguagePickerItems>[0]> = {}) =>
  buildLanguagePickerItems({
    selectedId: 'plain text',
    detectedId: null,
    nameOf: (id) => id,
    t: (key) => key,
    onPick: () => {},
    ...over,
  });

const titles = (rows: ReturnType<typeof items>): string[] =>
  rows.flatMap((row) => ('title' in row && typeof row.title === 'string' ? [row.title] : []));

describe('language picker, mind maps aside', () => {
  it('offers Mind Elixir by default', () => {
    expect(titles(items())).toContain(MIND_ELIXIR_LANGUAGE);
  });

  // Une installation sans cartes mentales ne doit pas proposer la langue qui
  // les dessine : la choisir donnerait un bloc dont l'aperçu ne vient jamais.
  it('leaves Mind Elixir out when mind maps are off', () => {
    expect(titles(items({ mindMap: false }))).not.toContain(MIND_ELIXIR_LANGUAGE);
  });

  // Couper les cartes mentales ne doit pas emporter la famille qui les porte :
  // markdown, latex et mermaid vivent dans la même section.
  it('keeps the rest of the family', () => {
    const without = titles(items({ mindMap: false }));
    expect(without).toContain('mermaid');
    expect(without).toContain('markdown');
    expect(without).toContain('latex');
  });

  it('keeps every other language too', () => {
    const withAll = titles(items());
    const without = titles(items({ mindMap: false }));
    expect(without).toEqual(withAll.filter((name) => name !== MIND_ELIXIR_LANGUAGE));
  });

  it('still offers it when asked for explicitly', () => {
    expect(titles(items({ mindMap: true }))).toContain(MIND_ELIXIR_LANGUAGE);
  });
});
