import { describe, expect, it } from 'vitest';
import { pageToMarkdown, markdownToPage } from './vault-format';
import type { OutputBlockData } from '../../types';

/** Une base et ses lignes, comme Blok les enregistre : des blocs voisins. */
function database(rows: number): OutputBlockData[] {
  const ids = Array.from({ length: rows }, (_, index) => `row-${index}`);
  return [
    { id: 'db', type: 'database', data: { schema: { columns: [{ id: 'c1', name: 'Nom', type: 'text' }] } }, content: ids },
    ...ids.map((id, index) => ({
      id,
      type: 'database-row',
      data: { properties: { c1: `valeur ${index}` }, position: `a${index}` },
      parent: 'db',
    })),
  ];
}

const linesOf = (blocks: OutputBlockData[]) =>
  pageToMarkdown({ id: 'p1', title: 'Base', blocks }).split('\n');

/**
 * Ce qu'un `git diff` montrerait : les lignes qui n'etaient pas la, et celles
 * qui ont disparu. Comparer par rang compterait un simple decalage comme un
 * changement, ce que git ne fait pas.
 */
function changedLines(before: string[], after: string[]): number {
  const count = (list: string[]) => list.reduce((acc, line) => acc.set(line, (acc.get(line) ?? 0) + 1), new Map<string, number>());
  const had = count(before), has = count(after);
  let changed = 0;
  for (const [line, times] of has) changed += Math.max(0, times - (had.get(line) ?? 0));
  for (const [line, times] of had) changed += Math.max(0, times - (has.get(line) ?? 0));
  return changed;
}

describe('a database in a vault', () => {
  it('survives the round trip, rows and all', () => {
    const blocks = database(3);
    const back = markdownToPage(pageToMarkdown({ id: 'p1', title: 'Base', blocks })).blocks;
    expect(back).toEqual(blocks);
  });

  // Ce qui decide si un coffre vaut quelque chose : changer une ligne ne doit
  // pas reecrire toute la base. Sinon chaque commit est un blob illisible et
  // deux machines se marchent dessus au moindre changement.
  it('rewrites one line when one row changes', () => {
    const before = linesOf(database(20));
    const blocks = database(20);
    const row = blocks.find((block) => block.id === 'row-7');
    if (row) row.data = { properties: { c1: 'change' }, position: 'a7' };
    // Une ligne partie, une ligne arrivee : le reste de la base ne bouge pas.
    expect(changedLines(before, linesOf(blocks))).toBe(2);
  });

  // Ajouter une ligne touche la ligne ajoutee et la liste des enfants de la
  // base, et rien d'autre.
  it('touches little when a row is added', () => {
    const before = linesOf(database(20));
    const after = linesOf(database(21));
    // La ligne ajoutee, ses deux clotures, et la base dont la liste d'enfants
    // s'allonge. Quatre-vingt-dix-neuf pour cent de la base ne bouge pas.
    expect(changedLines(before, after)).toBeLessThanOrEqual(6);
  });

  // Chaque ligne de la base a sa propre ligne de fichier : c'est ce qui laisse
  // git fusionner deux machines qui editent des lignes differentes.
  it('gives every row a line of its own', () => {
    const lines = linesOf(database(20));
    const rows = lines.filter((line) => line.includes('"database-row"'));
    expect(rows).toHaveLength(20);
  });

  it('keeps a big database readable line by line', () => {
    const lines = linesOf(database(200));
    expect(lines.filter((line) => line.includes('"database-row"'))).toHaveLength(200);
  });
});
