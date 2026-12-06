// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultAgentActor } from '../../../src/mcp/actor';
import { openMcpLive, openMcpStored } from '../agent/parity/mcp-harness';

import type { OutputData } from '../../../types';

const SEED: OutputData = {
  blocks: [{
    id: 'db',
    type: 'database',
    data: {
      title: 'Tasks',
      schema: [{ id: 't', name: 'Name', type: 'title', position: 'a0' }],
      views: [{ id: 'v1', name: 'Table', type: 'table', position: 'a0', filters: [], sorts: [], visibleProperties: [] }],
      activeViewId: 'v1',
    },
  }],
};

const ACTOR = defaultAgentActor('alice', 'parity');

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A row and the body of its page in ONE batch. Without a ref on addRow, filling
 * a hundred rows costs two round trips and a hundred ids carried between them.
 */
describe.each([['stored', openMcpStored], ['live', openMcpLive]] as const)('blok-mcp %s writes a row page body beside the row', (_mode, open) => {
  it('takes a ref on database.addRow and writes the body under it', async () => {
    const run = await open(SEED, ACTOR);

    try {
      const done = await run.execute({ commands: [
        { name: 'database.addRow', ref: 'row', args: { id: 'db', values: { t: 'Row' } } },
        { name: 'markdown.insert', args: { markdown: 'The body, written in the same batch.', parentId: '$row', position: 'end' } },
      ] });

      expect(done.ok).toBe(true);

      const blocks = run.output().blocks;
      const row = blocks.find(block => block.type === 'database-row');
      const body = blocks.find(block => block.type === 'paragraph');

      expect(row?.id).toBeTypeOf('string');
      expect(body?.parent).toBe(row?.id);
    } finally {
      await run.close();
    }
  });
});
