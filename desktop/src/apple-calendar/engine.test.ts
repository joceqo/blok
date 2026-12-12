import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyLinkState, runSync, type LinkConfig, type LinkState } from './engine';
import type { AppleCalendarAccess, AppleCalendarInfo, AppleEvent, AppleEventStore, DatabaseRowStore, EventFields, RowValues, SyncRow } from './types';

/** EventKit as a map: ids minted in order, lastModified the fake clock. */
class FakeEvents implements AppleEventStore {
  stored = new Map<string, AppleEvent>();
  clock = 1000;
  seq = 0;
  failSave = false;
  access = vi.fn(async (): Promise<AppleCalendarAccess> => 'authorized');
  requestAccess = vi.fn(async () => true);
  calendars = vi.fn(async (): Promise<AppleCalendarInfo[]> => []);
  createCalendar = vi.fn(async (title: string): Promise<AppleCalendarInfo> => ({ id: 'cal', title, writable: true, source: 'iCloud' }));
  async events_(calendarId: string): Promise<AppleEvent[]> {
    return [...this.stored.values()].filter(event => event.calendarId === calendarId).map(event => ({ ...event }));
  }
  events(calendarId: string): Promise<AppleEvent[]> { return this.events_(calendarId); }
  async find(calendarId: string, externalIds: string[]): Promise<AppleEvent[]> {
    return (await this.events_(calendarId)).filter(event => externalIds.includes(event.externalId));
  }
  async save(calendarId: string, fields: EventFields, id?: string): Promise<AppleEvent> {
    if (this.failSave) throw new Error('EventKit a refusé');
    const n = ++this.seq;
    const saved: AppleEvent = { ...fields, id: id ?? `e${n}`, externalId: id === undefined ? `x${n}` : (this.stored.get(id)?.externalId ?? `x${n}`), calendarId, lastModified: ++this.clock, recurring: false };

    this.stored.set(saved.id, saved);
    return { ...saved };
  }
  async remove(id: string): Promise<void> { this.stored.delete(id); }
  /** An edit made on the phone. */
  phone(event: Partial<AppleEvent> & { id: string }): void {
    const before = this.stored.get(event.id);

    this.stored.set(event.id, { externalId: `x-${event.id}`, calendarId: 'cal', title: '', start: '', end: '', allDay: true, recurring: false, ...before, ...event, lastModified: ++this.clock });
  }
}

class FakeRows implements DatabaseRowStore {
  rows_ = new Map<string, SyncRow>();
  seq = 0;
  closed = false;
  async rows(): Promise<SyncRow[]> { return [...this.rows_.values()].map(row => ({ ...row })); }
  async createRow(values: RowValues, externalId: string): Promise<string> {
    const id = `r${++this.seq}`;

    this.rows_.set(id, { id, ...values, editedAt: 1, externalId });
    return id;
  }
  async updateRow(rowId: string, values: RowValues): Promise<void> {
    const row = this.rows_.get(rowId);

    if (row !== undefined) this.rows_.set(rowId, { ...row, ...values });
  }
  async deleteRow(rowId: string): Promise<void> { this.rows_.delete(rowId); }
  async setExternalId(rowId: string, externalId: string | null): Promise<void> {
    const row = this.rows_.get(rowId);

    if (row === undefined) return;
    const { externalId: _old, ...rest } = row;

    this.rows_.set(rowId, externalId === null ? rest : { ...rest, externalId });
  }
  async close(): Promise<void> { this.closed = true; }
  edit(row: SyncRow): void { this.rows_.set(row.id, row); }
}

const config: LinkConfig = { databaseId: 'db', pageId: 'page-1', datePropertyId: 'p-date', calendarId: 'cal', calendarTitle: 'Blok essai' };

describe('runSync', () => {
  let events: FakeEvents;
  let rows: FakeRows;
  let state: LinkState;
  const sync = async (now = 10_000) => { state = await runSync({ config, state, events, rows, now, window: { from: '2026-01-01', to: '2027-12-31' } }); return state; };

  beforeEach(() => {
    vi.clearAllMocks();
    events = new FakeEvents();
    rows = new FakeRows();
    state = emptyLinkState();
  });

  it('pushes a row, writes the external id on it, and is quiet the second time', async () => {
    rows.edit({ id: 'a', title: 'Dentiste', date: '2026-12-14T09:00', editedAt: 5 });
    await sync();

    expect([...events.stored.values()]).toMatchObject([{ title: 'Dentiste', start: '2026-12-14T09:00', end: '2026-12-14T10:00', url: 'blok://page/page-1?row=a' }]);
    expect(rows.rows_.get('a')?.externalId).toBe('x1');
    expect(state.lastSync).toBe(10_000);

    const save = vi.spyOn(events, 'save');

    await sync();
    expect(save).not.toHaveBeenCalled();
    expect(events.stored.size).toBe(1);
    expect(rows.rows_.size).toBe(1);
  });

  it('pulls an event made on the phone into a new row, once', async () => {
    events.phone({ id: 'p1', title: 'Piscine', allDay: true, start: '2026-12-20', end: '2026-12-20' });
    await sync();
    await sync();

    expect([...rows.rows_.values()]).toMatchObject([{ title: 'Piscine', date: '2026-12-20', externalId: 'x-p1' }]);
  });

  it('follows an edit and a delete made on the phone', async () => {
    rows.edit({ id: 'a', title: 'Dentiste', date: '2026-12-14', editedAt: 5 });
    await sync();
    const [made] = events.stored.values();

    events.phone({ id: made.id, start: '2026-12-15', end: '2026-12-15' });
    await sync();
    expect(rows.rows_.get('a')?.date).toBe('2026-12-15');

    events.stored.delete(made.id);
    await sync();
    expect(rows.rows_.has('a')).toBe(false);
  });

  it('notes a conflict in the visible journal', async () => {
    rows.edit({ id: 'a', title: 'Dentiste', date: '2026-12-14', editedAt: 5 });
    await sync();
    const [made] = events.stored.values();

    rows.edit({ ...(rows.rows_.get('a') as SyncRow), title: 'Blok', editedAt: 1 });
    events.phone({ id: made.id, title: 'Apple' });
    await sync();

    expect(rows.rows_.get('a')?.title).toBe('Apple');
    expect(state.journal.at(-1)).toMatchObject({ kind: 'conflict', winner: 'apple' });
  });

  it('keeps going past a failed write and reports it', async () => {
    rows.edit({ id: 'a', title: 'Dentiste', date: '2026-12-14', editedAt: 5 });
    events.failSave = true;
    await sync();

    expect(state.lastError).toContain('EventKit a refusé');
    expect(state.journal.at(-1)).toMatchObject({ kind: 'error' });
    expect(state.pairs).toEqual([]);

    events.failSave = false;
    await sync();
    expect(state.lastError).toBeUndefined();
    expect(events.stored.size).toBe(1);
  });

  it('keeps the journal short', async () => {
    state = { ...state, journal: Array.from({ length: 60 }, (_, i) => ({ at: i, kind: 'skipped' as const, message: String(i) })) };
    await sync();

    expect(state.journal.length).toBe(50);
    expect(state.journal[0].message).toBe('10');
  });
});
