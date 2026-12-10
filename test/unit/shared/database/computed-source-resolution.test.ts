// @vitest-environment node
import { expect, it } from 'vitest';

import { ComputedProperties } from '../../../../src/shared/database/computed-properties';
import type { DatabaseRow, PropertyDefinition } from '../../../../src/shared/database/types';

const TARGET = 'target-db';

const schema: PropertyDefinition[] = [
  { id: 't', name: 'Name', type: 'title', position: 'a0' },
  { id: 'rel', name: 'Cycles', type: 'relation', position: 'a1', relation: { targetDatabaseId: TARGET } },
];

const rowsOf = (count: number, prefix: string): DatabaseRow[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    position: `a${i}`,
    properties: { t: 'Row', rel: [`${TARGET}-row-0`] },
  }));

/**
 * Resolving the target database re-reads every one of its row blocks, so doing it
 * per row turns one render into rows × target-rows block reads. A 200-row database
 * related to a 200-row database did ~800 full re-reads for a single pass.
 */
it('resolves a related database once per pass, not once per row', () => {
  const target = { schema, rows: rowsOf(200, `${TARGET}-row-`) };
  let resolutions = 0;
  const engine = new ComputedProperties('source-db');

  engine.apply(schema, rowsOf(200, 'r'), {
    databaseId: 'source-db',
    now: new Date(0),
    resolveDatabase: (id) => {
      if (id !== TARGET) return undefined;
      resolutions += 1;

      return target;
    },
  });

  expect(resolutions).toBeLessThanOrEqual(1);
});
