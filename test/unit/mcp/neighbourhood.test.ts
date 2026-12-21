import { describe, expect, it } from 'vitest';

import { neighbourhoodOf, neighbourhoods, type ReadBlock } from '../../../src/mcp/neighbourhood';

/**
 * Following an anchor used to answer the block alone. The reader then had to
 * guess which page they were in and which section held it — the two things an
 * anchor destroys by design.
 */
const page: ReadBlock[] = [
  { id: 'intro', type: 'paragraph', text: 'Blok dessine de deux manières.' },
  { id: 'h1', type: 'header', text: 'La mesure', attrs: { level: 2 } },
  { id: 'p1', type: 'paragraph', text: 'Le cœur est écrit en DOM impératif.' },
  { id: 'h2', type: 'header', text: 'Le style impératif', attrs: { level: 2 } },
  { id: 'h3', type: 'header', text: 'Ce qu’il donne', attrs: { level: 3 } },
  { id: 'cible', type: 'paragraph', text: 'Aucune dette de framework.' },
  { id: 'p2', type: 'paragraph', text: 'Rien entre le code et le DOM.' },
];

describe('le voisinage d’un bloc', () => {
  it('rend la page, la section et les deux voisins', () => {
    const found = neighbourhoodOf('cible', page, 'Deux façons de dessiner');

    expect(found?.page).toBe('Deux façons de dessiner');
    // The NEAREST heading above, not the first one: a reader says "Ce qu'il
    // donne", never "La mesure".
    expect(found?.section).toEqual({ text: 'Ce qu’il donne', level: 3 });
    expect(found?.before?.id).toBe('h3');
    expect(found?.after?.id).toBe('p2');
  });

  it('situe le bloc dans la page, pour dire s’il reste à lire', () => {
    // 6 sur 7 : presque la fin. Sans ce couple, rien ne distingue un extrait
    // d'une page entière, et on recharge tout par précaution.
    expect(neighbourhoodOf('cible', page)).toMatchObject({ at: 6, of: 7 });
    expect(neighbourhoodOf('intro', page)).toMatchObject({ at: 1, of: 7 });
  });

  it('donne le poids en caractères, et avoue quand c’est un plancher', () => {
    const total = page.reduce((sum, block) => sum + (block.text?.length ?? 0), 0);

    expect(neighbourhoodOf('cible', page)?.chars).toBe(total);
    // Nothing was cut here, so no warning to raise.
    expect(neighbourhoodOf('cible', page)?.partial).toBeUndefined();

    const cut = [{ id: 'a', type: 'paragraph', text: 'x'.repeat(160), truncated: true }];

    // A floor announced as a floor: the caller knows not to trust it as a total.
    expect(neighbourhoodOf('a', cut)).toMatchObject({ chars: 160, partial: true });
  });

  it('ne remonte jamais à une section située après le bloc', () => {
    const found = neighbourhoodOf('p1', page);

    expect(found?.section?.text).toBe('La mesure');
  });

  it('ne donne pas de section à un bloc qui précède tout titre', () => {
    expect(neighbourhoodOf('intro', page)?.section).toBeUndefined();
  });

  it('n’invente pas de voisin aux extrémités', () => {
    expect(neighbourhoodOf('intro', page)?.before).toBeUndefined();
    expect(neighbourhoodOf('p2', page)?.after).toBeUndefined();
  });

  it('abrège un voisin trop long plutôt que de recopier la page', () => {
    const long = [{ id: 'a', type: 'paragraph', text: 'x'.repeat(400) }, { id: 'b', type: 'paragraph' }];

    expect(neighbourhoodOf('b', long)?.before?.text).toBe('x'.repeat(120) + '…');
  });

  it('ignore un bloc absent au lieu d’échouer', () => {
    expect(neighbourhoodOf('fantome', page)).toBeUndefined();
    expect(neighbourhoods(['fantome'], page)).toBeUndefined();
  });

  it('répond pour chaque bloc demandé, le fantôme mis de côté', () => {
    const many = neighbourhoods(['cible', 'fantome', 'p1'], page, 'Titre');

    expect(Object.keys(many ?? {})).toEqual(['cible', 'p1']);
  });
});
