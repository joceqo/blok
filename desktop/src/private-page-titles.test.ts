import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishLegacyTitles } from './private-page-titles';

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('private pages made before titles stayed public', () => {
  it('gives back every real title, read with the key, and says which pages changed', async () => {
    const pages = [
      { id: 'moi', title: 'Page privée', sealed: true },
      { id: 'budget', title: 'Budget', sealed: true },
      { id: 'journal', title: 'Page privée', sealed: true },
      { id: 'clair', title: 'Page privée' },
    ];
    const titleOf = vi.fn(async (id: string) => ({ moi: 'Moi', journal: 'Journal' } as Record<string, string>)[id] ?? null);

    const changed = await publishLegacyTitles(pages, titleOf);

    expect(changed).toEqual(['moi', 'journal']);
    expect(pages.map((page) => page.title)).toEqual(['Moi', 'Budget', 'Journal', 'Page privée']);
    expect(titleOf).toHaveBeenCalledTimes(2);
  });

  it('leaves a page alone when its title cannot be read', async () => {
    const pages = [{ id: 'p', title: 'Page privée', sealed: true }];

    expect(await publishLegacyTitles(pages, async () => { throw new Error('verrouillées'); })).toEqual([]);
    expect(pages[0]!.title).toBe('Page privée');
  });
});
