import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppleCalendarSync, syncWindow, type StoredLink } from './controller';
import type { LinkConfig } from './engine';
import type { AppleEventStore, DatabaseRowStore, SyncRow } from './types';

const config: LinkConfig = { databaseId: 'db', pageId: 'page-1', datePropertyId: 'p-date', calendarId: 'cal', calendarTitle: 'Blok essai' };

const eventStore = (over: Partial<AppleEventStore> = {}): AppleEventStore => ({
  access: vi.fn(async () => 'authorized' as const),
  requestAccess: vi.fn(async () => true),
  calendars: vi.fn(async () => []),
  createCalendar: vi.fn(async (title: string) => ({ id: 'cal', title, writable: true, source: 'iCloud' })),
  events: vi.fn(async () => []),
  find: vi.fn(async () => []),
  save: vi.fn(async (calendarId, fields) => ({ ...fields, id: 'e1', externalId: 'x1', calendarId, lastModified: 1, recurring: false })),
  remove: vi.fn(async () => undefined),
  ...over,
});

const rowStore = (rows: SyncRow[] = []): DatabaseRowStore & { closed: number } => {
  const store = {
    closed: 0,
    rows: vi.fn(async () => rows),
    createRow: vi.fn(async () => 'r-new'),
    updateRow: vi.fn(async () => undefined),
    deleteRow: vi.fn(async () => undefined),
    setExternalId: vi.fn(async () => undefined),
    close: vi.fn(async () => { store.closed += 1; }),
  };

  return store;
};

describe('AppleCalendarSync', () => {
  let saved: StoredLink[][];
  const persistence = { load: vi.fn(async (): Promise<StoredLink[]> => []), save: vi.fn(async (links: StoredLink[]) => { saved.push(structuredClone(links)); }) };

  beforeEach(() => {
    vi.clearAllMocks();
    saved = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('links a database, syncs at once, closes the room and keeps the state', async () => {
    const rows = rowStore([{ id: 'r1', title: 'Dentiste', date: '2026-12-14', editedAt: 1 }]);
    const sync = new AppleCalendarSync({ persistence, events: eventStore(), openRows: async () => rows, now: () => 42 });

    await sync.connect(config);

    expect(rows.closed).toBe(1);
    expect(sync.link('db')?.state).toMatchObject({ lastSync: 42, pairs: [{ rowId: 'r1', eventId: 'e1' }] });
    expect(saved.at(-1)).toMatchObject([{ config, state: { lastSync: 42 } }]);
  });

  it('runs one pass at a time and one more for requests made meanwhile', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const opened = vi.fn(async () => { await gate; return rowStore(); });
    const sync = new AppleCalendarSync({ persistence, events: eventStore(), openRows: opened, now: () => 1 });

    await sync.restore([{ config, state: { pairs: [], journal: [] } }]);
    const first = sync.syncNow('db');
    const second = sync.syncNow('db');
    const third = sync.syncNow('db');

    release();
    await Promise.all([first, second, third]);
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('reports a missing Calendar access instead of syncing', async () => {
    const opened = vi.fn(async () => rowStore());
    const sync = new AppleCalendarSync({ persistence, events: eventStore({ access: vi.fn(async () => 'denied' as const) }), openRows: opened, now: () => 7 });

    await sync.restore([{ config, state: { pairs: [], journal: [] } }]);
    await sync.syncNow('db');

    expect(opened).not.toHaveBeenCalled();
    expect(sync.link('db')?.state.lastError).toMatch(/accès/);
  });

  it('reports a page it cannot open, and still closes nothing it did not open', async () => {
    const sync = new AppleCalendarSync({ persistence, events: eventStore(), openRows: async () => { throw new Error('Salle injoignable'); }, now: () => 7 });

    await sync.restore([{ config, state: { pairs: [], journal: [] } }]);
    await sync.syncNow('db');

    expect(sync.link('db')?.state).toMatchObject({ lastError: 'Salle injoignable', journal: [{ kind: 'error' }] });
  });

  it('stops: forgets the link and tells listeners', async () => {
    const sync = new AppleCalendarSync({ persistence, events: eventStore(), openRows: async () => rowStore(), now: () => 1 });
    const heard = vi.fn();

    await sync.restore([{ config, state: { pairs: [], journal: [] } }]);
    sync.subscribe(heard);
    await sync.disconnect('db');

    expect(sync.link('db')).toBeUndefined();
    expect(saved.at(-1)).toEqual([]);
    expect(heard).toHaveBeenCalled();
  });

  it('syncs every link a little after a change notification, once for a burst', async () => {
    vi.useFakeTimers();
    const opened = vi.fn(async () => rowStore());
    const sync = new AppleCalendarSync({ persistence, events: eventStore(), openRows: opened, now: () => 1 });

    await sync.restore([{ config, state: { pairs: [], journal: [] } }]);
    sync.changed();
    sync.changed();
    sync.changed();
    await vi.advanceTimersByTimeAsync(3000);

    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe('syncWindow', () => {
  it('looks a year back and two ahead, inside EventKit’s four-year limit', () => {
    expect(syncWindow(new Date(2026, 11, 13).getTime())).toEqual({ from: '2025-12-13', to: '2028-12-12' });
  });
});
