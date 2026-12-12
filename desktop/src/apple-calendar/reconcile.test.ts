import { describe, expect, it } from 'vitest';
import { dateToEventTimes, eventPrint, rowLink, rowPrint } from './mapping';
import { planSync, type Pair } from './reconcile';
import type { AppleEvent, SyncRow } from './types';

const PAGE = 'page-1';
const row = (over: Partial<SyncRow> = {}): SyncRow => ({ id: 'r1', title: 'Dentiste', date: '2026-12-14T09:00', editedAt: 100, ...over });
const event = (over: Partial<AppleEvent> = {}): AppleEvent => ({
  id: 'e1', externalId: 'x1', calendarId: 'cal', title: 'Dentiste',
  ...(dateToEventTimes('2026-12-14T09:00') ?? { start: '', end: '', allDay: false }),
  lastModified: 100, recurring: false, url: rowLink(PAGE, 'r1'), ...over,
});
const synced = (r: SyncRow, e: AppleEvent): Pair => ({ rowId: r.id, eventId: e.id, externalId: e.externalId, rowPrint: rowPrint(r), eventPrint: eventPrint(e) });
const plan = (input: { pairs?: Pair[]; rows?: SyncRow[]; events?: AppleEvent[] }) =>
  planSync({ pageId: PAGE, pairs: input.pairs ?? [], rows: input.rows ?? [], events: input.events ?? [], now: 5000 });

describe('planSync — Blok to Apple', () => {
  it('creates an event for a dated row never synced', () => {
    const { actions } = plan({ rows: [row()] });

    expect(actions).toEqual([{ kind: 'createEvent', rowId: 'r1', fields: { title: 'Dentiste', start: '2026-12-14T09:00', end: '2026-12-14T10:00', allDay: false, url: rowLink(PAGE, 'r1') } }]);
  });

  it('leaves an undated row alone', () => {
    expect(plan({ rows: [row({ date: null })] }).actions).toEqual([]);
  });

  it('does nothing when neither side changed', () => {
    const r = row(); const e = event();

    expect(plan({ pairs: [synced(r, e)], rows: [r], events: [e] }).actions).toEqual([{ kind: 'keep', pair: synced(r, e) }]);
  });

  it('moves the event when the row changed', () => {
    const before = row(); const e = event();
    const after = row({ date: '2026-12-15T14:00', editedAt: 200 });
    const { actions } = plan({ pairs: [synced(before, e)], rows: [after], events: [e] });

    expect(actions).toMatchObject([{ kind: 'updateEvent', rowId: 'r1', eventId: 'e1', fields: { start: '2026-12-15T14:00', end: '2026-12-15T15:00' } }]);
  });

  it('removes the event when the row loses its date', () => {
    const before = row(); const e = event();
    const { actions } = plan({ pairs: [synced(before, e)], rows: [row({ date: null, editedAt: 200 })], events: [e] });

    expect(actions).toEqual([{ kind: 'deleteEvent', eventId: 'e1', rowId: 'r1' }]);
  });

  it('removes the event when the row is deleted', () => {
    const r = row(); const e = event();

    expect(plan({ pairs: [synced(r, e)], rows: [], events: [e] }).actions).toEqual([{ kind: 'deleteEvent', eventId: 'e1' }]);
  });
});

describe('planSync — Apple to Blok', () => {
  it('creates a row for an event made on the phone', () => {
    const phone = event({ id: 'e2', externalId: 'x2', url: undefined, title: 'Piscine', allDay: true, start: '2026-12-20', end: '2026-12-20' });
    const { actions } = plan({ events: [phone] });

    expect(actions).toEqual([{ kind: 'createRow', event: phone, values: { title: 'Piscine', date: '2026-12-20' } }]);
  });

  it('updates the row when the event changed', () => {
    const r = row(); const before = event();
    const after = event({ start: '2026-12-14T11:00', end: '2026-12-14T13:00', lastModified: 300 });
    const { actions } = plan({ pairs: [synced(r, before)], rows: [r], events: [after] });

    expect(actions).toEqual([{ kind: 'updateRow', rowId: 'r1', event: after, values: { title: 'Dentiste', date: '2026-12-14T11:00/2026-12-14T13:00' } }]);
  });

  it('deletes the row when the event was deleted and the row did not change', () => {
    const r = row(); const e = event();

    expect(plan({ pairs: [synced(r, e)], rows: [r], events: [] }).actions).toEqual([{ kind: 'deleteRow', rowId: 'r1' }]);
  });

  it('keeps an edited row whose event was deleted, recreates the event and says so', () => {
    const before = row(); const e = event();
    const edited = row({ title: 'Dentiste (déplacé)', editedAt: 400 });
    const { actions, journal } = plan({ pairs: [synced(before, e)], rows: [edited], events: [] });

    expect(actions).toMatchObject([{ kind: 'createEvent', rowId: 'r1', fields: { title: 'Dentiste (déplacé)' } }]);
    expect(journal).toMatchObject([{ kind: 'conflict', rowId: 'r1' }]);
  });

  it('keeps a row whose event became recurring on the phone, and its pair', () => {
    const r = row(); const e = event();
    const weekly = event({ recurring: true, lastModified: 300 });
    const { actions } = plan({ pairs: [synced(r, e)], rows: [r], events: [weekly] });

    expect(actions).toEqual([{ kind: 'keep', pair: synced(r, e) }]);
  });

  it('never pushes a second event for a row whose event became recurring', () => {
    const r = row({ externalId: 'x1' });

    expect(plan({ rows: [r], events: [event({ recurring: true })] }).actions).toEqual([]);
  });

  it('leaves recurring events alone and says so once', () => {
    const weekly = event({ id: 'e3', externalId: 'x3', url: undefined, recurring: true });
    const { actions, journal } = plan({ events: [weekly, { ...weekly }] });

    expect(actions).toEqual([]);
    expect(journal).toMatchObject([{ kind: 'skipped' }]);
  });
});

describe('planSync — conflicts', () => {
  it('lets the later edit win: the event', () => {
    const before = row(); const e = event();
    const rowEdit = row({ title: 'Blok', editedAt: 200 });
    const eventEdit = event({ title: 'Apple', lastModified: 300 });
    const { actions, journal } = plan({ pairs: [synced(before, e)], rows: [rowEdit], events: [eventEdit] });

    expect(actions).toMatchObject([{ kind: 'updateRow', rowId: 'r1', values: { title: 'Apple' } }]);
    expect(journal).toMatchObject([{ kind: 'conflict', rowId: 'r1', winner: 'apple' }]);
  });

  it('lets the later edit win: the row', () => {
    const before = row(); const e = event();
    const rowEdit = row({ title: 'Blok', editedAt: 400 });
    const eventEdit = event({ title: 'Apple', lastModified: 300 });
    const { actions, journal } = plan({ pairs: [synced(before, e)], rows: [rowEdit], events: [eventEdit] });

    expect(actions).toMatchObject([{ kind: 'updateEvent', rowId: 'r1', eventId: 'e1', fields: { title: 'Blok' } }]);
    expect(journal).toMatchObject([{ kind: 'conflict', winner: 'blok' }]);
  });
});

describe('planSync — never duplicates', () => {
  it('relinks a row that carries the external id when the sync state was lost', () => {
    const r = row({ externalId: 'x1' }); const e = event();
    const { actions } = plan({ rows: [r], events: [e] });

    expect(actions).toEqual([{ kind: 'keep', pair: synced(r, e) }]);
  });

  it('relinks an event whose link names an unpaired row', () => {
    const r = row(); const e = event();

    expect(plan({ rows: [r], events: [e] }).actions).toMatchObject([{ kind: 'keep', pair: { rowId: 'r1', eventId: 'e1' } }]);
  });

  it('removes an event whose link names a row that no longer exists', () => {
    expect(plan({ rows: [], events: [event()] }).actions).toEqual([{ kind: 'deleteEvent', eventId: 'e1' }]);
  });

  it('finds a paired event by its external id when this Mac gave it a new id', () => {
    const r = row(); const e = event();
    const moved = event({ id: 'e1-bis' });
    const { actions } = plan({ pairs: [synced(r, e)], rows: [r], events: [moved] });

    expect(actions).toMatchObject([{ kind: 'keep', pair: { eventId: 'e1-bis', externalId: 'x1' } }]);
  });
});
