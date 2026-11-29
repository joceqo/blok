import { describe, expect, it } from 'vitest';
import { describeAgentUsage } from './agent-usage';

const now = Date.UTC(2026, 10, 29, 12, 0, 0);

describe('ce qu’il reste de l’abonnement', () => {
  it('dit la part consommée et quand la fenêtre repart', () => {
    const text = describeAgentUsage({ usedPercent: 62, resetsAt: Math.floor(now / 1000) + 3600 * 5, allowed: true }, now);

    expect(text).toContain('62');
    expect(text).toContain('5');
  });

  /**
   * A plan that refuses ordinary usage will not come back by waiting, so the
   * line must not read like a quota that is merely running low.
   */
  it('le dit autrement quand le plan ne laisse plus passer les demandes', () => {
    const text = describeAgentUsage({ usedPercent: 100, allowed: false }, now);

    expect(text).toMatch(/épuisé|indisponible/i);
  });

  it('ne montre pas de pourcentage qu’on ne lui a pas donné', () => {
    const text = describeAgentUsage({ allowed: true }, now);

    expect(text).not.toContain('%');
    expect(text).not.toContain('0');
    expect(text.length).toBeGreaterThan(0);
  });

  it('ne promet pas une remise à zéro déjà passée', () => {
    const text = describeAgentUsage({ usedPercent: 40, resetsAt: Math.floor(now / 1000) - 60, allowed: true }, now);

    expect(text).toContain('40');
    expect(text).not.toMatch(/-\d/);
  });
});
