import { describe, expect, it } from 'vitest';
import { agentUsageCard, agentUsageSkeleton, describeAgentUsage } from './agent-usage';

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

describe('la carte d’usage', () => {
  const card = (usage: Parameters<typeof agentUsageCard>[0]) => agentUsageCard(usage, 'Codex', now);

  it('montre la part remplie, pas seulement le chiffre', () => {
    const node = card({ usedPercent: 64, allowed: true });
    const bar = node.querySelector<HTMLElement>('[data-agent-usage-fill]');

    expect(bar?.style.width).toBe('64%');
    expect(node.textContent).toContain('64');
  });

  /** A bar that overflows its track reads as a bug, not as a quota exceeded. */
  it('ne déborde pas quand le compte est dépassé', () => {
    const bar = card({ usedPercent: 140, allowed: true }).querySelector<HTMLElement>('[data-agent-usage-fill]');

    expect(bar?.style.width).toBe('100%');
  });

  it('nomme le compte et le forfait quand on les lui donne', () => {
    const node = card({ usedPercent: 10, allowed: true, email: 'a@b.c', planType: 'self_serve_business_prolite' });

    expect(node.textContent).toContain('a@b.c');
    expect(node.textContent).toContain('Self serve business prolite');
  });

  it('se passe de barre quand aucun pourcentage n’a été rapporté', () => {
    const node = card({ allowed: true, email: 'a@b.c' });

    expect(node.querySelector('[data-agent-usage-fill]')).toBeNull();
    expect(node.textContent).toContain('a@b.c');
  });

  it('marque une carte dont le forfait ne passe plus', () => {
    const node = card({ usedPercent: 100, allowed: false });

    expect(node.getAttribute('data-agent-usage-spent')).toBe('true');
  });
});

describe('plusieurs fenêtres sur une carte', () => {
  it('dessine une barre par fenêtre, chacune avec son nom', () => {
    const node = agentUsageCard({
      allowed: true,
      windows: [
        { name: 'Limite sur 5 h', usedPercent: 3, resetsAt: Math.floor(now / 1000) + 3600 },
        { name: 'Limite hebdomadaire', usedPercent: 6 },
      ],
    }, 'Claude Code', now);

    expect(node.querySelectorAll('[data-agent-usage-fill]')).toHaveLength(2);
    expect(node.textContent).toContain('Limite sur 5 h');
    expect(node.textContent).toContain('Limite hebdomadaire');
    expect(node.textContent).toContain('3');
    expect(node.textContent).toContain('6');
  });

  /** The single-window shape still has to work: Codex reports exactly one. */
  it('retombe sur la fenêtre unique quand il n’y a pas de liste', () => {
    const node = agentUsageCard({ allowed: true, usedPercent: 65, windowMinutes: 10080 }, 'Codex', now);

    expect(node.querySelectorAll('[data-agent-usage-fill]')).toHaveLength(1);
    expect(node.textContent).toContain('65');
  });
});

describe('le squelette de chargement', () => {
  it('occupe la place des cartes à venir, pour que rien ne saute à l’arrivée', () => {
    const skeleton = agentUsageSkeleton(2);

    expect(skeleton.querySelectorAll('[data-agent-usage-card]')).toHaveLength(2);
    expect(skeleton.querySelectorAll('[data-agent-usage-track]')).toHaveLength(2);
  });

  /** A skeleton is scenery: a screen reader should be told, not made to read it. */
  it('se annonce comme un chargement et non comme des données', () => {
    const skeleton = agentUsageSkeleton(1);

    expect(skeleton.getAttribute('aria-busy')).toBe('true');
    expect(skeleton.querySelector('[data-agent-usage-card]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('ne montre aucun chiffre qu’on n’a pas encore', () => {
    expect(agentUsageSkeleton(2).textContent?.trim()).toBe('');
  });
});
