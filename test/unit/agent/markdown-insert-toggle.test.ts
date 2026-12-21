// @vitest-environment node
import { expect, it } from 'vitest';

import { openJsonSession, openStoreSession } from './harness';

it.each([openJsonSession, openStoreSession])('inserts a nested toggle through the agent commands', async open => {
  const session = open({ blocks: [{ id: 'outer', type: 'toggle', data: { text: 'Parent' } }] });
  try {
    const markdown = '<details><summary>Child</summary>\n\n- first\n- second\n\n</details>';
    const result = await session.execute({ commands: [
      { name: 'markdown.insert', args: { parentId: 'outer', markdown } },
      { name: 'markdown.export', args: { rootId: 'outer' } },
    ] });
    expect(result.ok ? null : result.error).toBeNull();
    expect(result.ok && result.results[1]).toMatchObject({
      markdown: '<details>\n<summary>Parent</summary>\n\n<details>\n<summary>Child</summary>\n\n- first\n- second\n\n</details>\n\n</details>',
    });
    const [, child, first, second] = session.output().blocks;
    expect(child).toMatchObject({ type: 'toggle', parent: 'outer' });
    expect([first.parent, second.parent]).toEqual([child.id, child.id]);
    expect([first.type, second.type]).toEqual(['list', 'list']);
  } finally {
    await session.close();
  }
});
