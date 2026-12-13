import { parseDateValue } from './date-value';
import { wallTime, zonedToEpoch } from './formula/dates';

/**
 * A repeating date, as Google Calendar and Apple Calendar keep one: ONE row,
 * its date value is the first occurrence (DTSTART/DTEND), and a rule beside it
 * says how it repeats. No row is ever made per occurrence.
 *
 * Stored on the row block as `data.recurrence[<date property id>]`:
 *
 * - `rrule`: an RFC 5545 RRULE value without the `RRULE:` prefix, so a sync with
 *   EventKit or iCalendar maps it 1:1. One string, not an object: the CRDT
 *   merges an object key by key, and two people changing the frequency and the
 *   days at once would end with a rule neither picked.
 * - `timeZone`: the IANA zone of the series. Occurrences keep the wall clock of
 *   the date value, so a 12:30 stays 12:30 across a DST change; the zone only
 *   turns an occurrence into an instant (and reads a UTC UNTIL).
 * - `exdates`: EXDATE, cancelled occurrences, keyed by their original start.
 * - `overrides`: RECURRENCE-ID, an occurrence moved or resized, keyed by its
 *   original start, its new date value as the property stores one.
 *
 * Both are maps, not lists, so two people cancelling two Tuesdays at once
 * keep both. A key is the original start as a date value part:
 * `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm` for a timed date.
 */
export interface DateRecurrence {
  rrule: string;
  timeZone?: string;
  exdates?: Record<string, true>;
  overrides?: Record<string, string>;
}

export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export const RECURRENCE_FREQUENCIES: readonly RecurrenceFrequency[] = ['daily', 'weekly', 'monthly', 'yearly'];

/** RFC 5545 weekday codes, Monday first. */
export const RRULE_WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

/** A parsed RRULE. `until` keeps its RRULE text (`YYYYMMDD` or `YYYYMMDDTHHMMSS[Z]`). */
export interface RecurrenceRule {
  freq: RecurrenceFrequency;
  interval?: number;
  /** `TU`; monthly also takes an ordinal: `2TU`, `-1FR`. */
  byDay?: string[];
  /** Monthly only: 1…31, or -1…-31 from the month's end. */
  byMonthDay?: number[];
  until?: string;
  count?: number;
}

/** A rule as an agent or the UI writes it: `until` is a day, `YYYY-MM-DD`. */
export interface RecurrenceRuleInput {
  freq: RecurrenceFrequency;
  interval?: number;
  byDay?: string[];
  byMonthDay?: number[];
  until?: string;
  count?: number;
}

export interface Occurrence {
  /** The original start: the EXDATE / RECURRENCE-ID key. */
  key: string;
  /** Its date value, as the property stores one. */
  value: string;
  /** Moved or resized on its own. */
  overridden: boolean;
}

const DAY_MS = 86_400_000;
/** Bounds the work on any stored rule: a rule comes from the document and may be anything. */
const MAX_PERIODS = 200_000;
const MAX_INTERVAL = 1000;
const MAX_COUNT = 100_000;

const BYDAY = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/;
const UNTIL = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/;

const positiveInt = (text: string, max: number): number | null => {
  if (!/^\d{1,6}$/.test(text)) return null;
  const n = Number(text);

  return n >= 1 && n <= max ? n : null;
};

/** Reads an RRULE value (the `RRULE:` prefix may be there). Null for anything Blok cannot expand exactly. */
export const parseRRule = (text: unknown): RecurrenceRule | null => {
  if (typeof text !== 'string') return null;
  const body = text.trim().replace(/^RRULE:/i, '');

  if (body === '') return null;
  const parts = new Map<string, string>();

  for (const part of body.split(';')) {
    const [name, value, ...rest] = part.split('=');

    if (value === undefined || rest.length > 0 || parts.has(name.toUpperCase())) return null;
    parts.set(name.toUpperCase(), value.toUpperCase());
  }

  const freq = parts.get('FREQ')?.toLowerCase() as RecurrenceFrequency | undefined;

  if (freq === undefined || !RECURRENCE_FREQUENCIES.includes(freq)) return null;
  const rule: RecurrenceRule = { freq };

  for (const [name, value] of parts) {
    switch (name) {
      case 'FREQ':
        break;
      case 'WKST':
        if (!(RRULE_WEEKDAYS as readonly string[]).includes(value)) return null;
        break;
      case 'INTERVAL': {
        const n = positiveInt(value, MAX_INTERVAL);

        if (n === null) return null;
        if (n > 1) rule.interval = n;
        break;
      }
      case 'COUNT': {
        const n = positiveInt(value, MAX_COUNT);

        if (n === null) return null;
        rule.count = n;
        break;
      }
      case 'UNTIL':
        if (!UNTIL.test(value)) return null;
        rule.until = value;
        break;
      case 'BYDAY': {
        const days = value.split(',');
        const ordinals = freq === 'monthly';

        if (freq !== 'weekly' && freq !== 'monthly') return null;
        for (const day of days) {
          const match = BYDAY.exec(day);
          const n = match?.[1] === undefined ? 0 : Number(match[1]);

          if (match === null || (match[1] !== undefined && (!ordinals || n === 0 || Math.abs(n) > 5))) return null;
        }
        rule.byDay = days;
        break;
      }
      case 'BYMONTHDAY': {
        const days = value.split(',').map(Number);

        if (freq !== 'monthly' || !days.every((d) => Number.isInteger(d) && d !== 0 && Math.abs(d) <= 31)) return null;
        rule.byMonthDay = days;
        break;
      }
      default:
        return null;
    }
  }
  // RFC 5545: UNTIL and COUNT MUST NOT occur in the same rule. BYDAY with BYMONTHDAY is an intersection Blok does not do.
  if ((rule.count !== undefined && rule.until !== undefined) || (rule.byDay !== undefined && rule.byMonthDay !== undefined)) return null;

  return rule;
};

/** Writes a rule as an RRULE value, in RFC 5545's usual part order. */
export const formatRRule = (rule: RecurrenceRule): string => [
  `FREQ=${rule.freq.toUpperCase()}`,
  ...(rule.interval !== undefined && rule.interval > 1 ? [`INTERVAL=${rule.interval}`] : []),
  ...(rule.byDay !== undefined && rule.byDay.length > 0 ? [`BYDAY=${rule.byDay.join(',')}`] : []),
  ...(rule.byMonthDay !== undefined && rule.byMonthDay.length > 0 ? [`BYMONTHDAY=${rule.byMonthDay.join(',')}`] : []),
  ...(rule.count !== undefined ? [`COUNT=${rule.count}`] : []),
  ...(rule.until !== undefined ? [`UNTIL=${rule.until}`] : []),
].join(';');

/** A zone the runtime knows, else UTC, so every client expands the same series. */
export const recurrenceZone = (timeZone: string | undefined): string => {
  if (timeZone === undefined) return 'UTC';
  // The Go server's engine has no Intl: the zone cannot be checked there, so it is kept as written.
  if (typeof Intl === 'undefined') return timeZone;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
};

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/**
 * The UNTIL text for "ends on `day`" (`YYYY-MM-DD`), inclusive. RFC 5545 §3.3.10:
 * a DATE for an all-day series; for a timed one, the end of that day in UTC.
 * Without Intl (the Go server's engine) a timed end stays a local wall time.
 */
const untilFor = (day: string, timed: boolean, timeZone: string): string => {
  const compact = day.replace(/-/g, '');

  if (!timed) return compact;
  const [y, m, d] = day.split('-').map(Number);

  try {
    const at = new Date(zonedToEpoch({ year: y, month: m, day: d, hour: 23, minute: 59, second: 59, ms: 0 }, recurrenceZone(timeZone)));

    return `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}T${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}Z`;
  } catch {
    return `${compact}T235959`;
  }
};

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The RRULE text for a rule input or a raw RRULE, checked; null when it is not
 * one Blok can expand. `start` is the series' first date value part.
 */
export const buildRRule = (rule: RecurrenceRuleInput | string, start: string, timeZone: string | undefined): string | null => {
  if (typeof rule === 'string') {
    const parsed = parseRRule(rule);

    return parsed === null ? null : formatRRule(parsed);
  }
  if (typeof rule !== 'object' || rule === null) return null;
  if (rule.until !== undefined && (typeof rule.until !== 'string' || !DAY_TEXT.test(rule.until))) return null;
  const until = rule.until === undefined ? undefined : untilFor(rule.until, start.includes('T'), recurrenceZone(timeZone));
  const text = formatRRule({
    freq: rule.freq,
    ...(rule.interval !== undefined ? { interval: rule.interval } : {}),
    ...(rule.byDay !== undefined ? { byDay: rule.byDay } : {}),
    ...(rule.byMonthDay !== undefined ? { byMonthDay: rule.byMonthDay } : {}),
    ...(rule.count !== undefined ? { count: rule.count } : {}),
    ...(until !== undefined ? { until } : {}),
  });

  // Round-trip through the parser: it is the one judge of what a rule may hold.
  if (!RECURRENCE_FREQUENCIES.includes(rule.freq) || (rule.interval !== undefined && (!Number.isInteger(rule.interval) || rule.interval < 1))) return null;
  if (rule.count !== undefined && (!Number.isInteger(rule.count) || rule.count < 1)) return null;
  if (rule.byDay !== undefined && (!Array.isArray(rule.byDay) || !rule.byDay.every((day) => typeof day === 'string'))) return null;
  if (rule.byMonthDay !== undefined && (!Array.isArray(rule.byMonthDay) || !rule.byMonthDay.every((day) => typeof day === 'number'))) return null;

  return parseRRule(text) === null ? null : text;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stored recurrence, cleaned: null when its rule does not parse. Malformed exception entries are left out. */
export const readRecurrence = (value: unknown): DateRecurrence | null => {
  if (!isRecord(value) || parseRRule(value.rrule) === null) return null;
  const exdates = isRecord(value.exdates)
    ? Object.fromEntries(Object.entries(value.exdates).filter(([, on]) => on === true)) as Record<string, true>
    : {};
  const overrides = isRecord(value.overrides)
    ? Object.fromEntries(Object.entries(value.overrides).filter(([, next]) => parseDateValue(next) !== null)) as Record<string, string>
    : {};

  return {
    rrule: value.rrule as string,
    ...(typeof value.timeZone === 'string' ? { timeZone: value.timeZone } : {}),
    ...(Object.keys(exdates).length > 0 ? { exdates } : {}),
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
  };
};

// ─── Wall-calendar math: day numbers since 1970-01-01, never a zone ───

const dayNumber = (day: string): number => {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);

  return Date.UTC(y, m - 1, d) / DAY_MS;
};

const dayText = (n: number): string => {
  const date = new Date(n * DAY_MS);

  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};

/** 0 = Monday … 6 = Sunday. */
const weekdayOf = (n: number): number => (new Date(n * DAY_MS).getUTCDay() + 6) % 7;

const daysIn = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

const dayOf = (year: number, month: number, day: number): number => Date.UTC(year, month - 1, day) / DAY_MS;

const weekdayIndex = (code: string): number => (RRULE_WEEKDAYS as readonly string[]).indexOf(code);

/** The days `entry` (`TU`, `2TU`, `-1FR`) names in one month. */
const monthWeekdays = (year: number, month: number, entry: string): number[] => {
  const match = BYDAY.exec(entry);

  if (match === null) return [];
  const want = weekdayIndex(match[2]);
  const first = dayOf(year, month, 1);
  const count = daysIn(year, month);
  const all = Array.from({ length: count }, (_, i) => first + i).filter((n) => weekdayOf(n) === want);

  if (match[1] === undefined) return all;
  const n = Number(match[1]);
  const picked = n > 0 ? all[n - 1] : all[all.length + n];

  return picked === undefined ? [] : [picked];
};

/** The days period `p` offers, sorted, before DTSTART is applied. */
const periodDays = (rule: RecurrenceRule, start: number, p: number): number[] => {
  const interval = rule.interval ?? 1;
  const first = new Date(start * DAY_MS);
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth() + 1;
  const date = first.getUTCDate();

  switch (rule.freq) {
    case 'daily':
      return [start + p * interval];
    case 'weekly': {
      const monday = start - weekdayOf(start) + p * 7 * interval;
      const days = rule.byDay === undefined ? [weekdayOf(start)] : rule.byDay.map(weekdayIndex);

      return [...new Set(days)].sort((a, b) => a - b).map((d) => monday + d);
    }
    case 'monthly': {
      const index = (month - 1) + p * interval;
      const y = year + Math.floor(index / 12);
      const m = (index % 12) + 1;
      const count = daysIn(y, m);

      if (rule.byMonthDay !== undefined) {
        return [...new Set(rule.byMonthDay.map((d) => (d > 0 ? d : count + d + 1)).filter((d) => d >= 1 && d <= count))]
          .sort((a, b) => a - b).map((d) => dayOf(y, m, d));
      }
      if (rule.byDay !== undefined) {
        return [...new Set(rule.byDay.flatMap((entry) => monthWeekdays(y, m, entry)))].sort((a, b) => a - b);
      }

      return date <= count ? [dayOf(y, m, date)] : [];
    }
    case 'yearly': {
      const y = year + p * interval;

      return date <= daysIn(y, month) ? [dayOf(y, month, date)] : [];
    }
  }
};

/** A period length no shorter than the real one, so a skip ahead never passes an occurrence. */
const LONGEST_PERIOD: Record<RecurrenceFrequency, number> = { daily: 1, weekly: 7, monthly: 31, yearly: 366 };

/** UNTIL as a wall time `YYYY-MM-DDTHH:mm:ss` in the series zone; a DATE runs to the end of its day. */
const untilWall = (until: string, timeZone: string): string => {
  const m = UNTIL.exec(until);

  if (m === null) return '';
  const [, y, mo, d, h, mi, s, z] = m;

  if (h === undefined) return `${y}-${mo}-${d}T23:59:59`;
  if (z === undefined) return `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  try {
    const w = wallTime(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)), timeZone);

    return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`;
  } catch {
    return `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  }
};

/** A date value part with its day replaced by `day`; the time stays. */
const withDay = (part: string, day: string): string => `${day}${part.slice(10)}`;

interface Series {
  rule: RecurrenceRule;
  start: string;
  end: string | undefined;
  startDay: number;
  /** Days from the start's day to the end's day. */
  spanDays: number;
  until: string | undefined;
}

const seriesOf = (value: unknown, recurrence: DateRecurrence | null | undefined): Series | null => {
  const parsed = parseDateValue(value);
  const rule = parseRRule(recurrence?.rrule);

  if (parsed === null || rule === null || recurrence === null || recurrence === undefined) return null;
  const startDay = dayNumber(parsed.start);

  if (!Number.isFinite(startDay)) return null;
  const end = parsed.end;

  return {
    rule,
    start: parsed.start.slice(0, parsed.hasTime ? 16 : 10),
    end: end === undefined ? undefined : end.slice(0, end.includes('T') ? 16 : 10),
    startDay,
    spanDays: end === undefined ? 0 : Math.max(0, dayNumber(end) - startDay),
    until: rule.until === undefined ? undefined : untilWall(rule.until, recurrenceZone(recurrence.timeZone)),
  };
};

const wallOf = (part: string): string => (part.length > 10 ? `${part}:00` : `${part}T00:00:00`);

/** The occurrence starting on day `n`, as its key and value. */
const occurrenceOn = (series: Series, n: number): { key: string; value: string } => {
  const key = withDay(series.start, dayText(n));

  return {
    key,
    value: series.end === undefined ? key : `${key}/${withDay(series.end, dayText(n + series.spanDays))}`,
  };
};

/**
 * Walks the series' original starts in order, from the first one that can
 * reach `fromDay`, until `stop` says so. Bounded however the rule reads.
 */
const walk = (series: Series, fromDay: number, visit: (n: number) => boolean): void => {
  const { rule, startDay } = series;
  const interval = rule.interval ?? 1;
  // COUNT needs every occurrence counted from DTSTART; otherwise skip to near the window.
  const firstPeriod = rule.count === undefined
    ? Math.max(0, Math.floor((fromDay - series.spanDays - startDay) / (LONGEST_PERIOD[rule.freq] * interval)) - 1)
    : 0;
  let emitted = 0;

  // RFC 5545: DTSTART is always the first occurrence, matched by the rule or not.
  if (firstPeriod === 0) {
    emitted = 1;
    if (!visit(startDay)) return;
  }
  for (let p = firstPeriod, guard = 0; guard < MAX_PERIODS; p++, guard++) {
    const days = periodDays(rule, startDay, p);

    for (const n of days) {
      if (n <= startDay) continue;
      if (rule.count !== undefined && emitted >= rule.count) return;
      if (series.until !== undefined && wallOf(withDay(series.start, dayText(n))) > series.until) return;
      emitted += 1;
      if (!visit(n)) return;
    }
  }
};

const spanOf = (value: string): { from: string; to: string } | null => {
  const parsed = parseDateValue(value);

  if (parsed === null) return null;
  const from = parsed.start.slice(0, 10);
  const to = (parsed.end ?? parsed.start).slice(0, 10);

  return from <= to ? { from, to } : { from: to, to: from };
};

/**
 * Every occurrence that touches the days `from`…`to` (inclusive, `YYYY-MM-DD`),
 * in start order: cancelled ones left out, moved ones at their new date.
 */
export const occurrencesBetween = (
  value: unknown,
  recurrence: DateRecurrence | null | undefined,
  from: string,
  to: string,
  limit = 2000
): Occurrence[] => {
  const series = seriesOf(value, recurrence);

  if (series === null || recurrence === null || recurrence === undefined) return [];
  const fromDay = dayNumber(from);
  const toDay = dayNumber(to);
  const exdates = recurrence.exdates ?? {};
  const overrides = recurrence.overrides ?? {};
  const found: Occurrence[] = [];

  walk(series, fromDay, (n) => {
    if (n > toDay || found.length >= limit) return false;
    if (n + series.spanDays < fromDay) return true;
    const { key, value: own } = occurrenceOn(series, n);

    if (exdates[key] !== true && overrides[key] === undefined) found.push({ key, value: own, overridden: false });

    return true;
  });
  // A moved occurrence shows where it went, wherever it came from.
  for (const [key, moved] of Object.entries(overrides)) {
    const span = spanOf(moved);

    if (span !== null && exdates[key] !== true && span.to >= from && span.from <= to && isOccurrence(value, recurrence, key)) {
      found.push({ key, value: moved, overridden: true });
    }
  }

  return found.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
};

/** Whether `key` is an original start of the series. */
export const isOccurrence = (value: unknown, recurrence: DateRecurrence | null | undefined, key: string): boolean => {
  const series = seriesOf(value, recurrence);

  if (series === null || key.length !== series.start.length || withDay(series.start, key.slice(0, 10)) !== key) return false;
  const target = dayNumber(key);
  let hit = false;

  walk(series, target, (n) => {
    hit = n === target;

    return n < target;
  });

  return hit;
};

/** The first occurrence starting on or after `day`, cancelled ones skipped, or null. Looks up to ten years ahead. */
export const nextOccurrence = (value: unknown, recurrence: DateRecurrence | null | undefined, day: string): Occurrence | null => {
  const horizon = dayText(dayNumber(day) + 3660);

  return occurrencesBetween(value, recurrence, day, horizon, 64).find((o) => o.value.slice(0, 10) >= day) ?? null;
};

/** The instant an occurrence part (`YYYY-MM-DD[THH:mm]`) names in a zone; an all-day one at its midnight. */
export const occurrenceInstant = (part: string, timeZone: string | undefined): number => {
  const [y, m, d] = part.slice(0, 10).split('-').map(Number);
  const [h, mi] = part.length > 10 ? part.slice(11, 16).split(':').map(Number) : [0, 0];

  return zonedToEpoch({ year: y, month: m, day: d, hour: h, minute: mi, second: 0, ms: 0 }, recurrenceZone(timeZone));
};

// ─── Edits: each gives a new recurrence; empty maps go away ───

const tidy = (recurrence: DateRecurrence, exdates: Record<string, true>, overrides: Record<string, string>): DateRecurrence => {
  const { exdates: _e, overrides: _o, ...rest } = recurrence;

  return {
    ...rest,
    ...(Object.keys(exdates).length > 0 ? { exdates } : {}),
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
  };
};

const without = <T>(map: Record<string, T> | undefined, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(map ?? {}).filter(([k]) => k !== key));

/** EXDATE: the occurrence that started at `key` no longer happens. */
export const cancelOccurrence = (recurrence: DateRecurrence, key: string): DateRecurrence =>
  tidy(recurrence, { ...recurrence.exdates, [key]: true }, without(recurrence.overrides, key));

/** RECURRENCE-ID: the occurrence that started at `key` now has the date value `value`. */
export const moveOccurrence = (recurrence: DateRecurrence, key: string, value: string): DateRecurrence =>
  tidy(recurrence, without(recurrence.exdates, key), { ...recurrence.overrides, [key]: value });

/** The occurrence at `key` goes back to what the rule says. */
export const restoreOccurrence = (recurrence: DateRecurrence, key: string): DateRecurrence =>
  tidy(recurrence, without(recurrence.exdates, key), without(recurrence.overrides, key));

const shiftDay = (part: string, days: number): string => withDay(part, dayText(dayNumber(part) + days));

/**
 * The whole series moved by `days`, as its date value is: plain weekdays
 * follow, and every exception key moves with the occurrence it names. Ordinal
 * weekdays and month days do not follow a shift in days; they stay.
 */
export const shiftRecurrence = (recurrence: DateRecurrence, days: number): DateRecurrence => {
  const rule = parseRRule(recurrence.rrule);

  if (rule === null || days === 0) return recurrence;
  const plain = rule.byDay?.every((day) => BYDAY.exec(day)?.[1] === undefined) === true;
  const byDay = rule.freq === 'weekly' && plain && rule.byDay !== undefined
    ? rule.byDay.map((day) => RRULE_WEEKDAYS[(((weekdayIndex(day) + days) % 7) + 7) % 7])
    : rule.byDay;
  const until = rule.until === undefined ? undefined : (() => {
    const m = UNTIL.exec(rule.until);

    if (m === null) return rule.until;
    const day = dayText(dayNumber(`${m[1]}-${m[2]}-${m[3]}`) + days).replace(/-/g, '');

    return `${day}${rule.until.slice(8)}`;
  })();
  const move = <T>(map: Record<string, T> | undefined, value: (v: T) => T): Record<string, T> =>
    Object.fromEntries(Object.entries(map ?? {}).map(([key, v]) => [shiftDay(key, days), value(v)]));

  return tidy(
    { ...recurrence, rrule: formatRRule({ ...rule, ...(byDay !== undefined ? { byDay } : {}), ...(until !== undefined ? { until } : {}) }) },
    move(recurrence.exdates, (on) => on),
    // A moved occurrence keeps its place relative to the series.
    move(recurrence.overrides, (v) => v.split('/').map((part) => shiftDay(part, days)).join('/'))
  );
};

/**
 * The series after its first date changed from `before` to `after` (date value
 * start parts): days move it as a series move does; a new time renames the
 * exception keys, since a key is an original start. A date that gains or loses
 * its time drops the exceptions: their keys no longer fit.
 */
export const rebaseRecurrence = (recurrence: DateRecurrence, before: string, after: string): DateRecurrence => {
  if (before === after) return recurrence;
  if (before.includes('T') !== after.includes('T')) return tidy(recurrence, {}, {});
  const shifted = shiftRecurrence(recurrence, dayNumber(after) - dayNumber(before));
  const time = after.slice(10, 16);

  if (before.slice(10, 16) === time) return shifted;
  const rekey = <T>(map: Record<string, T> | undefined): Record<string, T> =>
    Object.fromEntries(Object.entries(map ?? {}).map(([key, v]) => [`${key.slice(0, 10)}${time}`, v]));

  return tidy(shifted, rekey(shifted.exdates), rekey(shifted.overrides));
};

/** A new rule for a series: exceptions that no longer name an occurrence go. */
export const withRule = (value: unknown, recurrence: DateRecurrence, rrule: string): DateRecurrence => {
  const next: DateRecurrence = { ...recurrence, rrule };
  const keep = (key: string): boolean => isOccurrence(value, next, key);

  return tidy(
    next,
    Object.fromEntries(Object.entries(recurrence.exdates ?? {}).filter(([key]) => keep(key))) as Record<string, true>,
    Object.fromEntries(Object.entries(recurrence.overrides ?? {}).filter(([key]) => keep(key)))
  );
};

/**
 * A row's repeating dates after a value write, as the editor keeps them: a
 * cleared date drops its rule, a new first date carries the series along.
 */
export const followedRecurrences = (
  rules: Record<string, unknown>,
  before: Record<string, unknown>,
  values: Record<string, unknown>
): Record<string, unknown> => Object.fromEntries(Object.entries(rules).flatMap(([propertyId, stored]) => {
  if (!Object.hasOwn(values, propertyId)) return [[propertyId, stored]];
  const next = parseDateValue(values[propertyId]);
  const old = parseDateValue(before[propertyId]);
  const recurrence = readRecurrence(stored);

  if (next === null) return [];
  if (old === null || recurrence === null) return [[propertyId, stored]];

  return [[propertyId, rebaseRecurrence(recurrence, old.start.slice(0, old.hasTime ? 16 : 10), next.start.slice(0, next.hasTime ? 16 : 10))]];
}));

/**
 * "The whole series" for an occurrence edit: the first date `base` moved and
 * resized as the occurrence went from `from` to `to`, each end by its own days,
 * times taken from `to`. Null when a value is not a date.
 */
export const seriesValueFor = (base: unknown, from: unknown, to: unknown): string | null => {
  const b = parseDateValue(base);
  const f = parseDateValue(from);
  const t = parseDateValue(to);

  if (b === null || f === null || t === null) return null;
  const moved = (part: string, delta: number, like: string): string =>
    withDay(like.slice(0, like.includes('T') ? 16 : 10), dayText(dayNumber(part) + delta));
  const start = moved(b.start, dayNumber(t.start) - dayNumber(f.start), t.start);

  if (t.end === undefined) return start;

  return `${start}/${moved(b.end ?? b.start, dayNumber(t.end) - dayNumber(f.end ?? f.start), t.end)}`;
};
