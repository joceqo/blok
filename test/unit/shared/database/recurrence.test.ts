import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildRRule,
  cancelOccurrence,
  isOccurrence,
  moveOccurrence,
  nextOccurrence,
  rebaseRecurrence,
  seriesValueFor,
  occurrenceInstant,
  occurrencesBetween,
  parseRRule,
  readRecurrence,
  restoreOccurrence,
  shiftRecurrence,
  withRule,
} from '../../../../src/shared/database/recurrence';
import type { DateRecurrence } from '../../../../src/shared/database/recurrence';

/** Piscine: every Tuesday 12:30–13:30, Paris. 2026-12-15 is a Tuesday. */
const PISCINE_VALUE = '2026-12-15T12:30/2026-12-15T13:30';
const piscine = (extra: Partial<DateRecurrence> = {}): DateRecurrence => ({ rrule: 'FREQ=WEEKLY;BYDAY=TU', timeZone: 'Europe/Paris', ...extra });

const starts = (value: string, recurrence: DateRecurrence, from: string, to: string): string[] =>
  occurrencesBetween(value, recurrence, from, to).map((occurrence) => occurrence.value);

describe('recurrence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('parseRRule', () => {
    it('reads the RFC 5545 parts Blok supports', () => {
      expect(parseRRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=10')).toEqual({ freq: 'weekly', interval: 2, byDay: ['TU', 'TH'], count: 10 });
      expect(parseRRule('RRULE:FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20270630')).toEqual({ freq: 'monthly', byDay: ['-1FR'], until: '20270630' });
      expect(parseRRule('FREQ=MONTHLY;BYMONTHDAY=1,-1')).toEqual({ freq: 'monthly', byMonthDay: [1, -1] });
      expect(parseRRule('freq=daily;wkst=MO')).toEqual({ freq: 'daily' });
    });

    it('refuses what it cannot expand exactly, so no client shows a wrong series', () => {
      for (const bad of [
        '', 'FREQ=HOURLY', 'INTERVAL=2', 'FREQ=WEEKLY;INTERVAL=0', 'FREQ=WEEKLY;BYDAY=XX', 'FREQ=WEEKLY;BYDAY=1TU',
        'FREQ=WEEKLY;COUNT=2;UNTIL=20270101', 'FREQ=WEEKLY;BYSETPOS=1', 'FREQ=DAILY;BYMONTHDAY=3', 'FREQ=MONTHLY;BYMONTHDAY=0',
        'FREQ=MONTHLY;BYDAY=TU;BYMONTHDAY=3', 'FREQ=WEEKLY;UNTIL=2027', 'FREQ=WEEKLY;COUNT=0',
      ]) {
        expect(parseRRule(bad), bad).toBeNull();
      }
      expect(parseRRule(42)).toBeNull();
    });
  });

  describe('buildRRule', () => {
    it('writes a rule back as an RRULE value, with no INTERVAL=1', () => {
      expect(buildRRule({ freq: 'weekly', interval: 1, byDay: ['TU'] }, '2026-12-15T12:30', 'Europe/Paris')).toBe('FREQ=WEEKLY;BYDAY=TU');
      expect(buildRRule({ freq: 'monthly', interval: 2, count: 5 }, '2026-12-15', 'UTC')).toBe('FREQ=MONTHLY;INTERVAL=2;COUNT=5');
    });

    it('writes a day end as a DATE for an all-day start and as the end of that day in UTC for a timed one (RFC 5545 §3.3.10)', () => {
      expect(buildRRule({ freq: 'daily', until: '2027-06-30' }, '2026-12-15', 'Europe/Paris')).toBe('FREQ=DAILY;UNTIL=20270630');
      // 23:59:59 in Paris (summer, UTC+2) is 21:59:59Z.
      expect(buildRRule({ freq: 'daily', until: '2027-06-30' }, '2026-12-15T12:30', 'Europe/Paris')).toBe('FREQ=DAILY;UNTIL=20270630T215959Z');
    });

    it('keeps a raw RRULE that parses, and refuses one that does not', () => {
      expect(buildRRule('RRULE:FREQ=YEARLY', '2026-12-15', 'UTC')).toBe('FREQ=YEARLY');
      expect(buildRRule('FREQ=SECONDLY', '2026-12-15', 'UTC')).toBeNull();
      expect(buildRRule({ freq: 'weekly', byDay: ['Tuesday'] } as never, '2026-12-15', 'UTC')).toBeNull();
    });
  });

  describe('occurrencesBetween', () => {
    it('puts the piscine on every Tuesday, 12:30–13:30, without one row per week', () => {
      expect(starts(PISCINE_VALUE, piscine(), '2026-12-14', '2027-01-10')).toEqual([
        '2026-12-15T12:30/2026-12-15T13:30',
        '2026-12-22T12:30/2026-12-22T13:30',
        '2026-12-29T12:30/2026-12-29T13:30',
        '2027-01-05T12:30/2027-01-05T13:30',
      ]);
    });

    it('keeps the wall clock across a DST change: 12:30 in Paris before and after March 28, 2027', () => {
      const [before, after] = occurrencesBetween(PISCINE_VALUE, piscine(), '2027-03-22', '2027-03-31');

      expect(before.value.slice(0, 16)).toBe('2027-03-23T12:30');
      expect(after.value.slice(0, 16)).toBe('2027-03-30T12:30');
      // Winter: UTC+1, summer: UTC+2.
      expect(new Date(occurrenceInstant(before.key, 'Europe/Paris')).toISOString()).toBe('2027-03-23T11:30:00.000Z');
      expect(new Date(occurrenceInstant(after.key, 'Europe/Paris')).toISOString()).toBe('2027-03-30T10:30:00.000Z');
    });

    it('skips a cancelled occurrence (EXDATE) and draws a moved one at its new time (RECURRENCE-ID)', () => {
      const recurrence = piscine({
        exdates: { '2026-12-22T12:30': true },
        overrides: { '2026-12-29T12:30': '2026-12-29T13:00/2026-12-29T14:00' },
      });
      const shown = occurrencesBetween(PISCINE_VALUE, recurrence, '2026-12-14', '2027-01-03');

      expect(shown.map((o) => [o.key, o.value, o.overridden])).toEqual([
        ['2026-12-15T12:30', '2026-12-15T12:30/2026-12-15T13:30', false],
        ['2026-12-29T12:30', '2026-12-29T13:00/2026-12-29T14:00', true],
      ]);
    });

    it('shows a moved occurrence in the window it moved into, even from outside', () => {
      const recurrence = piscine({ overrides: { '2026-12-29T12:30': '2027-01-02T10:00/2027-01-02T11:00' } });

      expect(starts(PISCINE_VALUE, recurrence, '2027-01-01', '2027-01-03')).toEqual(['2027-01-02T10:00/2027-01-02T11:00']);
      expect(starts(PISCINE_VALUE, recurrence, '2026-12-28', '2026-12-30')).toEqual([]);
    });

    it('ignores an override or exdate that names no occurrence of the rule', () => {
      const recurrence = piscine({ exdates: { '2026-12-23T12:30': true }, overrides: { '2026-12-24T12:30': '2026-12-24T09:00' } });

      expect(starts(PISCINE_VALUE, recurrence, '2026-12-21', '2026-12-27')).toEqual(['2026-12-22T12:30/2026-12-22T13:30']);
    });

    it('counts DTSTART as the first occurrence and stops at COUNT', () => {
      expect(starts('2026-12-15', { rrule: 'FREQ=DAILY;COUNT=3' }, '2026-12-01', '2027-01-31')).toEqual(['2026-12-15', '2026-12-16', '2026-12-17']);
      // RFC 5545: an unsynchronised DTSTART still counts.
      expect(starts('2026-12-15', { rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=2' }, '2026-12-01', '2027-01-31')).toEqual(['2026-12-15', '2026-12-18']);
    });

    it('stops after UNTIL, inclusive, in the rule zone for a UTC end', () => {
      expect(starts('2026-12-15', { rrule: 'FREQ=WEEKLY;UNTIL=20261229' }, '2026-12-01', '2027-01-31')).toEqual(['2026-12-15', '2026-12-22', '2026-12-29']);
      // 22:59:59Z on the 29th is 23:59:59 in Paris: the 29th still counts.
      expect(starts(PISCINE_VALUE, piscine({ rrule: 'FREQ=WEEKLY;UNTIL=20261229T225959Z' }), '2026-12-01', '2027-01-31')).toHaveLength(3);
    });

    it('steps INTERVAL periods: every 2 weeks on Tuesday and Thursday', () => {
      expect(starts('2026-12-15', { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH' }, '2026-12-14', '2027-01-03')).toEqual(['2026-12-15', '2026-12-17', '2026-12-29', '2026-12-31']);
    });

    it('skips months without the day, as RFC 5545 does: the 31st is not in February', () => {
      expect(starts('2027-01-31', { rrule: 'FREQ=MONTHLY' }, '2027-01-01', '2027-05-31')).toEqual(['2027-01-31', '2027-03-31', '2027-05-31']);
    });

    it('reads an ordinal weekday and a month day from the end', () => {
      expect(starts('2026-12-25', { rrule: 'FREQ=MONTHLY;BYDAY=-1FR' }, '2026-12-01', '2027-02-28')).toEqual(['2026-12-25', '2027-01-29', '2027-02-26']);
      expect(starts('2026-12-08', { rrule: 'FREQ=MONTHLY;BYDAY=2TU' }, '2026-12-01', '2027-01-31')).toEqual(['2026-12-08', '2027-01-12']);
      expect(starts('2026-12-31', { rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1' }, '2026-12-01', '2027-02-28')).toEqual(['2026-12-31', '2027-01-31', '2027-02-28']);
    });

    it('repeats a Feb 29 yearly only in leap years', () => {
      expect(starts('2028-02-29', { rrule: 'FREQ=YEARLY' }, '2028-01-01', '2033-12-31')).toEqual(['2028-02-29', '2032-02-29']);
    });

    it('jumps far ahead without walking every period', () => {
      const from = '2526-12-14';

      expect(starts('2026-12-15', { rrule: 'FREQ=DAILY' }, from, '2526-12-15')).toEqual(['2526-12-14', '2526-12-15']);
    });

    it('carries a range across the window start: a multi-day occurrence that began before it', () => {
      expect(starts('2026-12-14/2026-12-16', { rrule: 'FREQ=WEEKLY' }, '2026-12-23', '2026-12-23')).toEqual(['2026-12-21/2026-12-23']);
    });

    it('gives nothing for a value that is not a date or a rule that does not parse', () => {
      expect(occurrencesBetween(undefined, piscine(), '2026-12-01', '2026-12-31')).toEqual([]);
      expect(occurrencesBetween(PISCINE_VALUE, { rrule: 'nope' }, '2026-12-01', '2026-12-31')).toEqual([]);
    });
  });

  describe('readRecurrence', () => {
    it('reads a stored recurrence and drops malformed exception entries', () => {
      expect(readRecurrence({ rrule: 'FREQ=DAILY', timeZone: 'Europe/Paris', exdates: { a: true, b: 'x' }, overrides: { c: '2026-12-01', d: 3 } }))
        .toEqual({ rrule: 'FREQ=DAILY', timeZone: 'Europe/Paris', exdates: { a: true }, overrides: { c: '2026-12-01' } });
      expect(readRecurrence({ rrule: 'FREQ=NEVER' })).toBeNull();
      expect(readRecurrence('FREQ=DAILY')).toBeNull();
    });
  });

  describe('occurrence edits', () => {
    it('cancels, moves and restores one occurrence by its original start', () => {
      const cancelled = cancelOccurrence(piscine(), '2026-12-22T12:30');

      expect(cancelled.exdates).toEqual({ '2026-12-22T12:30': true });
      const moved = moveOccurrence(cancelled, '2026-12-22T12:30', '2026-12-22T13:00/2026-12-22T14:00');

      // Moving a cancelled one brings it back at the new time.
      expect(moved.exdates).toBeUndefined();
      expect(moved.overrides).toEqual({ '2026-12-22T12:30': '2026-12-22T13:00/2026-12-22T14:00' });
      expect(restoreOccurrence(moved, '2026-12-22T12:30')).toEqual(piscine());
    });

    it('checks an occurrence key against the rule', () => {
      expect(isOccurrence(PISCINE_VALUE, piscine(), '2026-12-22T12:30')).toBe(true);
      expect(isOccurrence(PISCINE_VALUE, piscine(), '2026-12-22T12:00')).toBe(false);
      expect(isOccurrence(PISCINE_VALUE, piscine(), '2026-12-23T12:30')).toBe(false);
    });

    it('moves a whole series: the weekday and every exception key follow', () => {
      const recurrence = piscine({ exdates: { '2026-12-22T12:30': true }, overrides: { '2026-12-29T12:30': '2026-12-29T13:00' } });

      expect(shiftRecurrence(recurrence, 1)).toEqual({
        rrule: 'FREQ=WEEKLY;BYDAY=WE',
        timeZone: 'Europe/Paris',
        exdates: { '2026-12-23T12:30': true },
        overrides: { '2026-12-30T12:30': '2026-12-30T13:00' },
      });
      // Monthly ordinal weekdays cannot follow a shift in days: the rule stays.
      expect(shiftRecurrence({ rrule: 'FREQ=MONTHLY;BYDAY=-1FR' }, 1).rrule).toBe('FREQ=MONTHLY;BYDAY=-1FR');
    });

    it('a new rule keeps only the exceptions that still name an occurrence', () => {
      const recurrence = piscine({ exdates: { '2026-12-22T12:30': true, '2026-12-29T12:30': true } });

      expect(withRule(PISCINE_VALUE, recurrence, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU').exdates).toEqual({ '2026-12-29T12:30': true });
    });
  });

  describe('rebaseRecurrence', () => {
    const recurrence = piscine({ exdates: { '2026-12-22T12:30': true }, overrides: { '2026-12-29T12:30': '2026-12-29T13:00' } });

    it('follows a new first date: days shift the series, a new time renames the exception keys', () => {
      expect(rebaseRecurrence(recurrence, '2026-12-15T12:30', '2026-12-16T12:30')).toEqual(shiftRecurrence(recurrence, 1));
      expect(rebaseRecurrence(recurrence, '2026-12-15T12:30', '2026-12-15T13:00')).toEqual({
        ...piscine(),
        exdates: { '2026-12-22T13:00': true },
        overrides: { '2026-12-29T13:00': '2026-12-29T13:00' },
      });
      expect(rebaseRecurrence(recurrence, '2026-12-15T12:30', '2026-12-15T12:30')).toBe(recurrence);
    });

    it('drops the exceptions when the date gains or loses its time: their keys no longer fit', () => {
      expect(rebaseRecurrence(recurrence, '2026-12-15T12:30', '2026-12-15')).toEqual(piscine());
    });
  });

  describe('seriesValueFor', () => {
    it('gives the first date that moves the whole series as one occurrence was moved', () => {
      // The 29th moved to Wednesday 13:00–14:00: the series starts Wednesday the 16th at 13:00.
      expect(seriesValueFor(PISCINE_VALUE, '2026-12-29T12:30/2026-12-29T13:30', '2026-12-30T13:00/2026-12-30T14:00')).toBe('2026-12-16T13:00/2026-12-16T14:00');
      // A resize of the end only.
      expect(seriesValueFor('2026-12-15', '2026-12-22', '2026-12-22/2026-12-23')).toBe('2026-12-15/2026-12-16');
      expect(seriesValueFor('nope', '2026-12-22', '2026-12-23')).toBeNull();
    });
  });

  describe('nextOccurrence', () => {
    it('gives the first occurrence starting on or after a day, skipping cancelled ones', () => {
      expect(nextOccurrence(PISCINE_VALUE, piscine({ exdates: { '2026-12-22T12:30': true } }), '2026-12-16')?.key).toBe('2026-12-29T12:30');
      expect(nextOccurrence('2026-12-15', { rrule: 'FREQ=DAILY;COUNT=2' }, '2026-12-20')).toBeNull();
    });
  });
});
