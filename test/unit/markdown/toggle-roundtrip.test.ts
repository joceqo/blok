import { expect, it } from 'vitest';
import { markdownToBlocksWithReport } from '../../../src/markdown';
import { blocksToMarkdownWithReport } from '../../../src/view/blocks-to-markdown';

it('round trips an agent toggle, preserving marked summaries, nesting, code and siblings', async () => {
  const source = [
    'Before', '<details><summary>Outer **title**</summary>', 'First',
    '<details>', '<summary>Inside</summary>', '```html', '</details>', '```',
    '</details>', 'Last', '</details>', 'After',
  ].join('\n');
  const { blocks, warnings } = await markdownToBlocksWithReport(source);
  expect(warnings).toEqual([]);
  expect(blocks.map(b => b.type)).toEqual(['paragraph', 'toggle', 'paragraph', 'toggle', 'code', 'paragraph', 'paragraph']);
  const [, outer, first, inner, code, last, after] = blocks;
  expect(outer.content).toEqual([first.id, inner.id, last.id]);
  expect(inner.content).toEqual([code.id]);
  expect(inner.parent).toBe(outer.id);
  expect(code.parent).toBe(inner.id);
  expect(code.data.code).toBe('</details>');
  expect(after.parent).toBeUndefined();
  const out = blocksToMarkdownWithReport({ blocks });
  expect(out.warnings).toEqual([]);
  expect(out.markdown).toContain('<summary>Outer **title**</summary>');
  const again = await markdownToBlocksWithReport(out.markdown);
  expect(blocksToMarkdownWithReport({ blocks: again.blocks })).toEqual(out);
});

it('keeps malformed markup visible and reports the loss', async () => {
  const result = await markdownToBlocksWithReport('<details><summary>Broken</summary>\nBody');
  expect(result.blocks.some(block => block.type === 'toggle')).toBe(false);
  expect(result.warnings.some(warning => warning.construct === 'html')).toBe(true);
});

it('reads a compact details element with a body on the same line', async () => {
  const { blocks, warnings } = await markdownToBlocksWithReport('<details><summary>Title</summary>short **body**</details>');
  expect(warnings).toEqual([]);
  expect(blocks.map(b => b.type)).toEqual(['toggle', 'paragraph']);
  expect(blocks[1].parent).toBe(blocks[0].id);
  expect(blocks[1].data.text).toEqual([{ text: 'short ' }, { text: 'body', marks: { bold: true } }]);
});

it('keeps the toggle inside its list item when exporting and importing', async () => {
  const out = blocksToMarkdownWithReport({ blocks: [
    { id: 'item', type: 'list', data: { style: 'unordered', text: 'Item' } },
    { id: 'toggle', type: 'toggle', parent: 'item', data: { text: 'More' } },
    { id: 'body', type: 'paragraph', parent: 'toggle', data: { text: 'Body' } },
  ] });
  const { blocks, warnings } = await markdownToBlocksWithReport(out.markdown);
  expect(warnings).toEqual([]);
  expect(blocks.map(b => b.type)).toEqual(['list', 'toggle', 'paragraph']);
  expect(blocks[1].parent).toBe(blocks[0].id);
  expect(blocks[2].parent).toBe(blocks[1].id);
});
