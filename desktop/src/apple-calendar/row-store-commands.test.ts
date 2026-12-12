import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentStore } from '../../../src/components/modules/yjs/document-store';
import { YBlockSerializer } from '../../../src/components/modules/yjs/serializer';
import { buildMcpContracts } from '../../../src/view/mcp-contracts';
import { htmlToSegmentsNode } from '../../../src/view/rich-text-node';
import { rowStoreOver } from './row-store';

/**
 * The row store against the real agent commands, on a document in memory: the
 * same path a sync pass takes, minus the socket.
 */
describe('rowStoreOver', () => {
  const contracts = buildMcpContracts({ pageTitles: 'off' });
  const target = { databaseId: 'db', datePropertyId: 'p-date', calendarId: 'cal', actor: { id: 'u1', name: 'Apple Calendrier' } };
  let store: DocumentStore;

  beforeEach(() => {
    vi.clearAllMocks();
    store = new DocumentStore(new YBlockSerializer({ htmlToSegments: htmlToSegmentsNode, richTextFieldsFor: contracts.richTextFieldsFor }));
    store.fromJSON([
      {
        id: 'db', type: 'database', content: ['r1'],
        data: {
          schema: [{ id: 'p-title', name: 'Nom', type: 'title', position: 'a0' }, { id: 'p-date', name: 'Date', type: 'date', position: 'a1' }],
          views: [{ id: 'v1', name: 'Table', type: 'table', position: 'a0', sorts: [], filters: [], visibleProperties: ['p-title', 'p-date'] }],
          activeViewId: 'v1',
        },
      },
      { id: 'r1', type: 'database-row', parent: 'db', data: { title: 'Dentiste', position: 'a0', properties: { 'p-title': 'Dentiste', 'p-date': '2026-12-14' } } },
    ]);
  });

  it('reads, creates, updates and deletes rows, and keeps the event id on the row', async () => {
    const rows = rowStoreOver(store, target, contracts, async () => undefined);

    expect(await rows.rows()).toEqual([{ id: 'r1', title: 'Dentiste', date: '2026-12-14', editedAt: 0 }]);

    const created = await rows.createRow({ title: 'Piscine', date: '2026-12-20T12:30/2026-12-20T13:30' }, 'x-piscine');

    expect(await rows.rows()).toContainEqual(expect.objectContaining({ id: created, title: 'Piscine', date: '2026-12-20T12:30/2026-12-20T13:30', externalId: 'x-piscine' }));

    await rows.updateRow('r1', { title: 'Dentiste (déplacé)', date: '2026-12-15' });
    await rows.setExternalId('r1', 'x1');
    expect((await rows.rows()).find(row => row.id === 'r1')).toMatchObject({ title: 'Dentiste (déplacé)', date: '2026-12-15', externalId: 'x1' });

    await rows.updateRow('r1', { title: 'Dentiste (déplacé)', date: null });
    expect((await rows.rows()).find(row => row.id === 'r1')?.date).toBeNull();

    await rows.setExternalId('r1', null);
    await rows.deleteRow(created);
    expect(await rows.rows()).toEqual([expect.objectContaining({ id: 'r1' })]);
    expect((await rows.rows())[0].externalId).toBeUndefined();
  });

  it('closes the room once, after the agent', async () => {
    const closeRoom = vi.fn(async () => undefined);
    const rows = rowStoreOver(store, target, contracts, closeRoom);

    await rows.close();
    expect(closeRoom).toHaveBeenCalledTimes(1);
  });
});
