// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { AgentCommand } from '../../../types/agent';
import { openJsonSession, openStoreSession } from './harness';

const seed = { blocks: [
  { id: 'intro', type: 'paragraph', data: { text: 'Old intro' } },
  { id: 'part', type: 'toggle', data: { text: 'Jobs' }, content: ['child'] },
  { id: 'child', type: 'paragraph', data: { text: [{ text: 'Nested', marks: { bold: true } }] }, parent: 'part' },
  { id: 'keep', type: 'paragraph', data: { text: 'Untouched' } },
  { id: 'image', type: 'image', data: { url: '/files/diagram.png', caption: 'Diagram' } },
] };
const wrap = (from: string[]): AgentCommand => ({ name: 'toggle.wrap', args: { from, title: 'Backend' } });

describe.each([['stored', openJsonSession], ['live', openStoreSession]] as const)('toggle.wrap on %s', (_name, open) => {
  it('groups existing siblings in document order at the first sibling, retaining their contents', async () => {
    const session = open(seed);

    try {
      const originalChild = session.output().blocks.find(block => block.id === 'child');
      const view = await session.read({ detail: 'outline' });

      expect(view.blocks.find(block => block.id === 'image')).toMatchObject({ attrs: { caption: 'Diagram' } });
      const result = await session.execute({ expectRevision: view.revision, commands: [wrap(['image', 'part'])] });

      expect(result).toMatchObject({ ok: true, results: [{ childIds: ['part', 'image'] }] });
      const blocks = session.output().blocks;
      const group = blocks.find(block => block.content?.includes('part'));

      expect(group).toMatchObject({ type: 'toggle', content: ['part', 'image'] });
      expect(blocks.filter(block => !block.parent).map(block => block.id)).toEqual(['intro', group?.id, 'keep']);
      expect(blocks.find(block => block.id === 'part')).toMatchObject({ parent: group?.id, content: ['child'] });
      expect(blocks.find(block => block.id === 'child')).toEqual(originalChild);
      expect(blocks.find(block => block.id === 'image')).toMatchObject({ parent: group?.id, data: { url: '/files/diagram.png' } });
    } finally {
      await session.close();
    }
  });

  it('rejects stale edits and can wrap a child at its own depth', async () => {
    const session = open(seed);

    try {
      const { revision } = await session.read();

      await session.execute({ commands: [{ name: 'doc.setTitle', args: { title: 'Concurrent change' } }] });
      expect(await session.execute({ expectRevision: revision, commands: [wrap(['child'])] }))
        .toMatchObject({ ok: false, error: { code: 'STALE' } });
      expect(session.output().blocks).toHaveLength(seed.blocks.length);

      const result = await session.execute({ commands: [wrap(['child'])] });

      expect(result).toMatchObject({ ok: true, results: [{ childIds: ['child'] }] });
      expect(session.output().blocks.find(block => block.content?.includes('child')))
        .toMatchObject({ type: 'toggle', parent: 'part' });
    } finally {
      await session.close();
    }
  });

  it.each([['part', 'child'], ['intro', 'intro'], ['image', 'missing']])('rolls back a batch with an invalid selection %s, %s', async (a, b) => {
    const session = open(seed);

    try {
      const before = session.output().blocks;
      const result = await session.execute({ commands: [
        { name: 'text.replace', args: { id: 'intro', range: { find: 'Old' }, with: 'New' } },
        wrap([a, b]),
      ] });

      expect(result).toMatchObject({ ok: false, error: { code: a === b ? 'INVALID_ARGS' : 'PRECONDITION_FAILED' } });
      expect(session.output().blocks).toEqual(before);
    } finally {
      await session.close();
    }
  });
});
