import { describe, expect, it } from 'vitest';
import { readSyncRows } from './row-store';

const database = { id: 'db', type: 'database', parent: null, data: { schema: [{ id: 'p-title', type: 'title', name: 'Nom' }, { id: 'p-date', type: 'date', name: 'Date' }] } };

describe('readSyncRows', () => {
  it('reads title, date, edit time and this calendar’s external id', () => {
    const blocks = [
      database,
      { id: 'r1', type: 'database-row', parent: 'db', lastEditedAt: 77, data: { title: 'Dentiste', properties: { 'p-date': '2026-12-14' }, appleCalendar: { calendarId: 'cal', externalId: 'x1' } } },
      { id: 'r2', type: 'database-row', parent: 'db', data: { properties: { 'p-title': 'Ancien titre' } } },
    ];

    expect(readSyncRows(blocks, 'db', 'p-date', 'cal')).toEqual([
      { id: 'r1', title: 'Dentiste', date: '2026-12-14', editedAt: 77, externalId: 'x1' },
      { id: 'r2', title: 'Ancien titre', date: null, editedAt: 0 },
    ]);
  });

  it('skips templates, rows of another database, and an id written for another calendar', () => {
    const blocks = [
      database,
      { id: 't', type: 'database-row', parent: 'db', data: { template: true, properties: {} } },
      { id: 'o', type: 'database-row', parent: 'other', data: { properties: {} } },
      { id: 'r', type: 'database-row', parent: 'db', data: { properties: { 'p-date': '2026-12-14' }, appleCalendar: { calendarId: 'autre', externalId: 'x9' } } },
    ];

    expect(readSyncRows(blocks, 'db', 'p-date', 'cal')).toEqual([{ id: 'r', title: '', date: '2026-12-14', editedAt: 0 }]);
  });

  it('says so when the database left its page', () => {
    expect(() => readSyncRows([], 'db', 'p-date', 'cal')).toThrow(/plus dans sa page/);
  });
});
