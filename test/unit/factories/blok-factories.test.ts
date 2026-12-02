import { describe, expect, it } from 'vitest';

import { databaseBlocks, resetSeed } from '../../factories/blok';

/**
 * These factories exist to produce the shapes the hand-written seeds never do:
 * a board view grouped on a real property, several property types, rows whose
 * values could actually have been typed by someone.
 */
describe('fabriques de blocs Blok', () => {
  it('rend exactement la même database pour une graine donnée', () => {
    resetSeed(42);
    const first = databaseBlocks({ rows: 4 });
    resetSeed(42);
    const second = databaseBlocks({ rows: 4 });

    // A fixture that drifts between runs turns every snapshot test into a
    // coin toss, so determinism is the property that matters most here.
    expect(second).toEqual(first);
  });

  it('change de contenu quand la graine change', () => {
    resetSeed(1);
    const one = databaseBlocks({ rows: 4 });
    resetSeed(2);
    const two = databaseBlocks({ rows: 4 });

    expect(two).not.toEqual(one);
  });

  it('ne donne à une ligne que des valeurs de son propre schéma', () => {
    resetSeed(7);
    const { database, rows } = databaseBlocks({ rows: 6 });
    const known = new Set(database.data.schema.map((property) => property.id));

    for (const row of rows) {
      for (const id of Object.keys(row.data.properties)) expect(known).toContain(id);
    }
  });

  it('choisit une option déclarée pour chaque valeur de select', () => {
    resetSeed(11);
    const { database, rows } = databaseBlocks({ rows: 8 });
    const select = database.data.schema.find((property) => property.type === 'select');
    if (!select) throw new Error('la fabrique doit produire une propriété select');
    const options = new Set((select.config?.options ?? []).map((option) => option.id));

    const chosen = rows.map((row) => row.data.properties[select.id]).filter(Boolean);
    expect(chosen.length).toBeGreaterThan(0);
    for (const value of chosen) expect(options).toContain(value);
  });

  it('groupe la vue board sur une propriété qui existe', () => {
    resetSeed(3);
    const { database } = databaseBlocks({ rows: 3, views: ['table', 'board'] });
    const board = database.data.views.find((view) => view.type === 'board');
    if (!board) throw new Error('la fabrique doit produire une vue board');
    const known = database.data.schema.map((property) => property.id);

    // A groupBy pointing at nothing renders an empty board: the fixture would
    // look rich and prove nothing.
    expect(known).toContain(board.groupBy);
  });

  it('donne à chaque vue les propriétés visibles que l’outil exige', () => {
    resetSeed(13);
    const { database } = databaseBlocks({ rows: 3, views: ['table', 'board'] });
    const known = database.data.schema.map((property) => property.id);

    // `visibleProperties` is required by the database tool: a view without it
    // is refused outright, so a fixture missing it can never be loaded.
    for (const view of database.data.views) {
      expect(view.visibleProperties?.length).toBeGreaterThan(0);
      for (const id of view.visibleProperties ?? []) expect(known).toContain(id);
    }
  });

  it('désigne une vue active qui fait partie des vues', () => {
    resetSeed(5);
    const { database } = databaseBlocks({ rows: 2, views: ['table', 'board'] });
    expect(database.data.views.map((view) => view.id)).toContain(database.data.activeViewId);
  });
});
