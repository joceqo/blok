import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Blok } from '../../../../src/blok';
import { Paragraph } from '../../../../src/tools/paragraph';
import { DatabaseTool } from '../../../../src/tools/database';
import { DatabaseRowTool } from '../../../../src/tools/database-row';
import type { OutputBlockData, OutputData } from '../../../../types';

interface TestEditor {
  isReady: Promise<unknown>;
  save: () => Promise<OutputData>;
  destroy: () => void;
}

const quiet = async (): Promise<void> => {
  await new Promise(resolve => {
    setTimeout(resolve, 0);
  });
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => {
      requestAnimationFrame(() => resolve(undefined));
    });
  }
  await new Promise(resolve => {
    setTimeout(resolve, 0);
  });
};

/** One database whose first row carries a body of child blocks, as an agent writes it. */
const doc = (): OutputBlockData[] => [
  {
    id: 'db',
    type: 'database',
    data: {
      schema: [{ id: 't', name: 'Name', type: 'title', position: 'a0' }],
      views: [{ id: 'v', name: 'Table', type: 'table', position: 'a0', sorts: [], filters: [], visibleProperties: [] }],
      activeViewId: 'v',
    },
    content: ['r1', 'r2'],
  },
  { id: 'r1', type: 'database-row', parent: 'db', data: { properties: { t: 'One' }, position: 'a0', bodyBlocks: true }, content: ['p1'] },
  { id: 'p1', type: 'paragraph', parent: 'r1', data: { text: 'The body an agent wrote.' } },
  { id: 'r2', type: 'database-row', parent: 'db', data: { properties: { t: 'Two' }, position: 'a1' } },
];

interface RowPagesMock extends Record<string, unknown> {
  settle: () => void;
}

/**
 * A host that keeps row pages in its own documents, as the desktop app does:
 * `lookup` finds no page (a row carries its own pageId there) and answers over
 * IPC, so the drawer is on screen by the time it does. `settle` plays that out.
 */
const rowPages = (): RowPagesMock => {
  const waiting: Array<() => void> = [];

  return {
    lookup: vi.fn(() => new Promise(resolve => {
      waiting.push(() => resolve(null));
    })),
    copyFromLegacy: vi.fn(),
    reconcileLegacy: vi.fn(),
    mount: vi.fn(() => ({ destroy: vi.fn() })),
    settle: (): void => {
      waiting.splice(0).forEach(answer => answer());
    },
  };
};

let editor: TestEditor | undefined;
let holder: HTMLDivElement | undefined;

const make = async (config: Record<string, unknown>): Promise<void> => {
  editor = new Blok({
    holder,
    dataModel: 'hierarchical',
    tools: {
      paragraph: Paragraph,
      database: { class: DatabaseTool, config },
      'database-row': DatabaseRowTool,
    },
    data: { blocks: doc() },
  } as never) as unknown as TestEditor;
  await editor.isReady;
  await quiet();
};

const q = <T extends Element = HTMLElement>(selector: string): T | null => holder?.querySelector<T>(selector) ?? null;

const openRow = async (rowId: string): Promise<void> => {
  q(`[data-row-id="${rowId}"] [data-blok-database-table-open]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await quiet();
};

const shownBody = (): string => q('[data-blok-database-drawer-editor]')?.textContent ?? '';

describe('a row page body made of child blocks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    holder = document.createElement('div');
    document.body.appendChild(holder);
  });

  afterEach(() => {
    editor?.destroy();
    editor = undefined;
    holder?.remove();
    document.querySelectorAll('[data-blok-popover]').forEach(el => el.remove());
    vi.restoreAllMocks();
  });

  it('shows in the peek where the host has no row pages', async () => {
    await make({});
    await openRow('r1');

    expect(q('[data-blok-database-drawer-editor] [data-blok-id="p1"]')).not.toBeNull();
    expect(shownBody()).toContain('The body an agent wrote.');
  });

  it('shows in the peek where the host keeps row pages elsewhere and this row has none', async () => {
    const pages = rowPages();

    await make({ rowPages: pages });
    await openRow('r1');
    pages.settle();
    await quiet();

    expect(q('[data-blok-database-drawer-editor] [data-blok-id="p1"]')).not.toBeNull();
    expect(shownBody()).toContain('The body an agent wrote.');
  });

  it('shows the first row body when lookup completes before the side peek content is attached', async () => {
    const pages = rowPages();
    await make({ rowPages: pages });
    const styles = document.createElement('style');

    styles.id = 'blok-styles';
    document.head.append(styles);
    try {
      q('[data-row-id="r1"] [data-blok-database-table-open]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(pages.lookup).toHaveBeenCalledWith({ rowId: 'r1' });
      expect(q('[data-blok-database-drawer-editor]')).toBeNull();

      pages.settle();
      await quiet();

      expect(shownBody()).toContain('The body an agent wrote.');
    } finally {
      styles.remove();
    }
  });

  it('leaves a row with no body of its own to the host page flow', async () => {
    const pages = rowPages();

    await make({ rowPages: pages });
    await openRow('r2');
    pages.settle();
    await quiet();

    expect(q('[data-blok-database-drawer-editor] [data-blok-id="p1"]')).toBeNull();
    expect(pages.mount).not.toHaveBeenCalled();
  });
});
