import { describe, expect, it } from 'vitest';
import { dateToEventTimes, eventPrint, eventToRowValues, rowIdFromLink, rowLink, rowPrint } from './mapping';
import type { AppleEvent } from './types';

const event = (over: Partial<AppleEvent> = {}): AppleEvent => ({
  id: 'ev1', externalId: 'ext1', calendarId: 'cal', title: 'Dentiste',
  start: '2026-12-14T09:00', end: '2026-12-14T10:00', allDay: false,
  lastModified: 1000, recurring: false, ...over,
});

describe('dateToEventTimes', () => {
  it('turns a day into a one-day all-day event', () => {
    expect(dateToEventTimes('2026-12-14')).toEqual({ start: '2026-12-14', end: '2026-12-14', allDay: true });
  });

  it('keeps a day range inclusive', () => {
    expect(dateToEventTimes('2026-12-14/2026-12-16')).toEqual({ start: '2026-12-14', end: '2026-12-16', allDay: true });
  });

  it('gives a point in time one hour, across midnight too', () => {
    expect(dateToEventTimes('2026-12-14T09:30')).toEqual({ start: '2026-12-14T09:30', end: '2026-12-14T10:30', allDay: false });
    expect(dateToEventTimes('2026-12-31T23:30')).toEqual({ start: '2026-12-31T23:30', end: '2027-01-01T00:30', allDay: false });
  });

  it('keeps a timed range as it is', () => {
    expect(dateToEventTimes('2026-12-14T09:00/2026-12-14T11:15')).toEqual({ start: '2026-12-14T09:00', end: '2026-12-14T11:15', allDay: false });
  });

  it('reads a legacy UTC timestamp as local wall time', () => {
    const local = new Date('2026-10-09T15:00:00.000Z');
    const hh = String(local.getHours()).padStart(2, '0');

    expect(dateToEventTimes('2026-10-09T15:00:00.000Z')?.start).toBe(`${local.getFullYear()}-10-${String(local.getDate()).padStart(2, '0')}T${hh}:00`);
  });

  it('gives null for no date or a value that is not one', () => {
    expect(dateToEventTimes(null)).toBeNull();
    expect(dateToEventTimes('demain')).toBeNull();
  });
});

describe('eventToRowValues', () => {
  it('writes a one-day all-day event as a day', () => {
    expect(eventToRowValues(event({ allDay: true, start: '2026-12-14', end: '2026-12-14' })))
      .toEqual({ title: 'Dentiste', date: '2026-12-14' });
  });

  it('writes a multi-day event as a day range', () => {
    expect(eventToRowValues(event({ allDay: true, start: '2026-12-14', end: '2026-12-15' })).date).toBe('2026-12-14/2026-12-15');
  });

  it('writes a timed event as a range', () => {
    expect(eventToRowValues(event({ end: '2026-12-14T11:00' })).date).toBe('2026-12-14T09:00/2026-12-14T11:00');
  });

  it('keeps a point in time a point when the event still lasts the default hour', () => {
    expect(eventToRowValues(event({ start: '2026-12-14T10:00', end: '2026-12-14T11:00' }), '2026-12-14T09:00').date).toBe('2026-12-14T10:00');
  });

  it('writes a zero-length event as a point', () => {
    expect(eventToRowValues(event({ end: '2026-12-14T09:00' })).date).toBe('2026-12-14T09:00');
  });
});

describe('prints', () => {
  it('match after a round trip, whichever side wrote it', () => {
    const fromRow = dateToEventTimes('2026-12-14T09:00');

    if (fromRow === null) throw new Error('no times');
    const written = event({ ...fromRow, title: 'Dentiste' });

    expect(rowPrint({ title: 'Dentiste', date: '2026-12-14T09:00' })).toBe(eventPrint(written));
    expect(rowPrint(eventToRowValues(written, '2026-12-14T09:00'))).toBe(eventPrint(written));
  });

  it('differ when the title or the time changes', () => {
    expect(rowPrint({ title: 'A', date: '2026-12-14' })).not.toBe(rowPrint({ title: 'B', date: '2026-12-14' }));
    expect(eventPrint(event())).not.toBe(eventPrint(event({ start: '2026-12-14T09:05' })));
  });
});

describe('row links', () => {
  it('carries the row id and reads it back', () => {
    const link = rowLink('page-1', 'row-9');

    expect(link).toBe('blok://page/page-1?row=row-9');
    expect(rowIdFromLink(link, 'page-1')).toBe('row-9');
  });

  it('ignores a link to another page or another scheme', () => {
    expect(rowIdFromLink('blok://page/page-2?row=row-9', 'page-1')).toBeUndefined();
    expect(rowIdFromLink('https://example.org/?row=row-9', 'page-1')).toBeUndefined();
    expect(rowIdFromLink(undefined, 'page-1')).toBeUndefined();
  });
});
