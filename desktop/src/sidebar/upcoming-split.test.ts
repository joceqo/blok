import { describe, expect, it } from 'vitest';

import { splitUpcoming, upcomingActionLabel } from './upcoming-split';

const events = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `e${index}` }));

/**
 * The sidebar showed ten events, which pushed the pages out of sight. Three is
 * enough to answer "what is next"; the rest belongs to the calendar.
 */
describe('répartition des événements à venir', () => {
  it('n’en montre que trois et compte le reste', () => {
    const { shown, hidden } = splitUpcoming(events(10), 10);

    expect(shown).toHaveLength(3);
    expect(hidden).toBe(7);
  });

  it('ne propose rien de plus quand tout tient', () => {
    const { shown, hidden } = splitUpcoming(events(2), 10);

    expect(shown).toHaveLength(2);
    // No "voir plus" for nothing: the button would lie about there being more.
    expect(hidden).toBe(0);
  });

  it('respecte une préférence plus basse que trois', () => {
    // A user who asked for fewer gets fewer; the cap is a ceiling, not a quota.
    expect(splitUpcoming(events(10), 0).shown).toHaveLength(0);
  });

  it('traite une absence de préférence comme le plafond', () => {
    expect(splitUpcoming(events(10), undefined).shown).toHaveLength(3);
  });
});

describe('le libellé du seul bouton', () => {
  it('invite au calendrier quand rien n’est caché', () => {
    // Two buttons with the same icon and the same action were one too many;
    // with nothing held back, the calendar itself is the offer.
    expect(upcomingActionLabel(0)).toBe('Voir le calendrier');
  });

  it('compte ce qui est caché, au singulier comme au pluriel', () => {
    expect(upcomingActionLabel(1)).toBe('Voir 1 autre');
    expect(upcomingActionLabel(2)).toBe('Voir 2 autres');
    expect(upcomingActionLabel(8)).toBe('Voir 8 autres');
  });
});
