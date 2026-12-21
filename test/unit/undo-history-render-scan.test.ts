import { afterEach, expect, it, vi } from 'vitest';
import { Paragraph, Table } from '../../src/tools';

let restore: (() => void) | undefined;

afterEach(() => {
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

/**
 * Capturing a caret scans the whole editor for a tool's selection mark. Rendering a
 * document inserts one block per table cell, and each insert ran that scan over a DOM
 * that was still growing — quadratic work for a selection no user can have made yet.
 */
it('does not scan the document for a tool selection while rendering it', async () => {
  const { Blok } = await import('../../src/blok');
  const selectors: string[] = [];
  const original = Element.prototype.querySelectorAll;

  Element.prototype.querySelectorAll = function patched(this: Element, selector: string) {
    selectors.push(selector);

    return original.call(this, selector) as ReturnType<typeof original>;
  } as typeof original;
  restore = (): void => { Element.prototype.querySelectorAll = original; };

  const holder = document.createElement('div');

  document.body.appendChild(holder);

  const editor = new Blok({
    holder,
    tools: { paragraph: Paragraph, table: Table },
    data: { blocks: [{ type: 'table', data: { content:
      Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => ({ content: 'x' }))) } }] as never },
  });

  await editor.isReady;
  restore();
  restore = undefined;

  const scans = selectors.filter((selector) => selector.includes('tool-selection'));

  editor.destroy();
  holder.remove();

  expect(scans).toHaveLength(0);
});
