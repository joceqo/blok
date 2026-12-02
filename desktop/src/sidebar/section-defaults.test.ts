import { describe, expect, it } from 'vitest';

import { defaultSort } from './section-defaults';

/**
 * Sorting by last edit is right for "Récents" — that section *is* the recent
 * ones. Everywhere else it means the tree rearranges itself as you work: open
 * a page, the sync writes, it jumps to the top and everything slides down.
 */
describe('tri par défaut d’une section', () => {
  it('classe les récents par date de modification', () => {
    expect(defaultSort('recents')).toBe('edited');
  });

  it('laisse les autres sections dans leur ordre', () => {
    // `manual` keeps the order the workspace gives: the pages stay where the
    // reader last saw them.
    expect(defaultSort('workspace')).toBe('manual');
    expect(defaultSort('favorites')).toBe('manual');
    expect(defaultSort('Privé')).toBe('manual');
  });
});
