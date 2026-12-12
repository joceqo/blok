import { parseDateValue } from '../../../src/shared/database/date-value';
import type { AppleEvent, EventTimes, RowValues } from './types';

/** A point in time has no end; Apple needs one. It gets this many minutes. */
export const DEFAULT_EVENT_MINUTES = 60;

const pad = (n: number): string => String(n).padStart(2, '0');
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const wallOf = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** A stored part with a time, as local `YYYY-MM-DDTHH:mm`. Older full timestamps are read as instants. */
const wallTime = (part: string): string => {
  const plain = part.slice(0, 16);

  if (WALL.test(plain) && part.length === 16) return plain;
  const instant = new Date(part);

  return Number.isNaN(instant.getTime()) ? plain : (/[Zz]|[+-]\d{2}:?\d{2}$/.test(part) ? wallOf(instant) : plain);
};

const dateOfWall = (wall: string): Date => {
  const m = WALL.exec(wall);

  return m === null ? new Date(Number.NaN) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
};

const addMinutes = (wall: string, minutes: number): string => {
  const date = dateOfWall(wall);

  date.setMinutes(date.getMinutes() + minutes);

  return wallOf(date);
};

const minutesBetween = (start: string, end: string): number => (dateOfWall(end).getTime() - dateOfWall(start).getTime()) / 60_000;

/** The event a row's date makes, or null when the row has no date. */
export const dateToEventTimes = (value: string | null): EventTimes | null => {
  const parsed = parseDateValue(value);

  if (parsed === null) return null;
  if (!parsed.hasTime) {
    const start = parsed.start.slice(0, 10);
    const end = parsed.end === undefined ? start : parsed.end.slice(0, 10);

    return DAY.test(start) && DAY.test(end) ? { start, end: end < start ? start : end, allDay: true } : null;
  }
  const start = wallTime(parsed.start);
  // A range ending on a bare day ends with that day.
  const end = parsed.end === undefined
    ? addMinutes(start, DEFAULT_EVENT_MINUTES)
    : parsed.end.includes('T') ? wallTime(parsed.end) : `${parsed.end.slice(0, 10)}T23:59`;

  return WALL.test(start) && WALL.test(end) ? { start, end: end < start ? start : end, allDay: false } : null;
};

/**
 * The row values an event writes. `previous` is the row's date before: a
 * point in time stays a point while the event lasts the default hour, so a
 * round trip never turns it into a range.
 */
export const eventToRowValues = (event: AppleEvent, previous?: string | null): RowValues => {
  if (event.allDay) {
    return { title: event.title, date: event.end > event.start ? `${event.start}/${event.end}` : event.start };
  }
  const length = minutesBetween(event.start, event.end);
  const wasPoint = typeof previous === 'string' && parseDateValue(previous)?.hasTime === true && parseDateValue(previous)?.end === undefined;
  const point = length <= 0 || (wasPoint && length === DEFAULT_EVENT_MINUTES);

  return { title: event.title, date: point ? event.start : `${event.start}/${event.end}` };
};

/**
 * What the sync compares, in the event's terms. A row and the event it made
 * print the same, so each side's change since the last sync shows on its own.
 */
export const rowPrint = (values: RowValues): string => JSON.stringify([values.title.trim(), dateToEventTimes(values.date)]);

export const eventPrint = (event: AppleEvent): string => {
  // A zero-length event reads back as a point, which a row prints with the default hour.
  const end = !event.allDay && minutesBetween(event.start, event.end) <= 0 ? addMinutes(event.start, DEFAULT_EVENT_MINUTES) : event.end;

  return JSON.stringify([event.title.trim(), { start: event.start, end, allDay: event.allDay }]);
};

/** The event's URL: the database's page, and the row. */
export const rowLink = (pageId: string, rowId: string): string =>
  `blok://page/${encodeURIComponent(pageId)}?row=${encodeURIComponent(rowId)}`;

/** The row a link names, when it points into this page. */
export const rowIdFromLink = (link: string | undefined, pageId: string): string | undefined => {
  if (link === undefined) return undefined;
  try {
    const url = new URL(link);

    if (url.protocol !== 'blok:' || url.host !== 'page' || decodeURIComponent(url.pathname.slice(1)) !== pageId) return undefined;

    return url.searchParams.get('row') ?? undefined;
  } catch {
    return undefined;
  }
};
