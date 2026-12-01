import { describe, expect, it, vi } from 'vitest';
import { rowPageEditorOptions, type RowPagesDeps } from './row-pages-options';
import { createRowPages } from './row-pages';

const remoteDeps = (): RowPagesDeps => ({
  documentId: (pageId) => `ws-key:${pageId}`,
  tools: { paragraph: {} },
  locale: 'fr',
  remote: {
    server: 'https://blok.test/api/blok',
    ticket: vi.fn(async (doc: string) => `ticket-for-${doc}`),
    user: { id: 'u1', name: 'Jo' },
  },
});

describe('a row page editor', () => {
  it('names the ROW document on every channel', () => {
    const options = rowPageEditorOptions('row-page', document.createElement('div'), remoteDeps());

    // A wrong id here joins another room: the row would show another page's body.
    expect(options.documentId).toBe('ws-key:row-page');
    expect(options.collaboration).toMatchObject({ doc: 'row-page' });
  });

  it('asks for a ticket on the row page, not on the page holding the database', async () => {
    const deps = remoteDeps();
    const options = rowPageEditorOptions('row-page', document.createElement('div'), deps);
    const ticket = options.ticket as (input?: { doc?: string }) => Promise<string>;

    expect(await ticket()).toBe('ticket-for-row-page');
    expect(deps.remote?.ticket).toHaveBeenCalledWith('row-page');
  });

  it('reads and writes the row page when the workspace is local', async () => {
    const read = vi.fn(async () => ({ blocks: [] }));
    const write = vi.fn(async () => undefined);
    const options = rowPageEditorOptions('row-page', document.createElement('div'), {
      documentId: (pageId) => pageId, tools: {}, locale: 'fr', local: { read, write },
    });
    const persistence = options.persistence as { load(): Promise<unknown>; save(data: unknown): Promise<void> };

    await persistence.load();
    await persistence.save({ blocks: [] });

    expect(read).toHaveBeenCalledWith('row-page');
    expect(write).toHaveBeenCalledWith('row-page', { blocks: [] });
    // A local workspace has no room to join.
    expect(options).not.toHaveProperty('collaboration');
  });

  it('never invents a page: the server migration creates them', async () => {
    const pages = createRowPages(remoteDeps());

    // A row carries its own pageId since migration 31; there is no directory.
    await expect(pages.lookup({ rowId: 'r1' })).resolves.toBeNull();
    await expect(pages.copyFromLegacy({ rowId: 'r1', operationId: 'op', body: { blocks: [] } })).rejects.toThrow();
  });

  it('offers navigate only when the host can open a full page', () => {
    expect(createRowPages(remoteDeps()).navigate).toBeUndefined();
    expect(createRowPages({ ...remoteDeps(), navigate: () => undefined }).navigate).toBeTypeOf('function');
  });
});
