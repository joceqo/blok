import { describe, expect, it } from 'vitest';
import { ekRuleToRRule, occurrenceKey, rruleToEkRule, type EkRecurrenceRule } from './recurrence';

describe('ekRuleToRRule', () => {
  it('writes a weekly rule on days', () => {
    const rule: EkRecurrenceRule = { frequency: 'weekly', interval: 1, daysOfWeek: [{ day: 3 }, { day: 5 }] };

    expect(ekRuleToRRule(rule, '2026-12-15T12:30')).toBe('FREQ=WEEKLY;BYDAY=TU,TH');
  });

  it('keeps the interval and a count', () => {
    expect(ekRuleToRRule({ frequency: 'daily', interval: 2, end: { count: 10 } }, '2026-12-15')).toBe('FREQ=DAILY;INTERVAL=2;COUNT=10');
  });

  it('writes ordinal week days and month days for a monthly rule', () => {
    expect(ekRuleToRRule({ frequency: 'monthly', interval: 1, daysOfWeek: [{ day: 6, week: -1 }] }, '2026-12-25')).toBe('FREQ=MONTHLY;BYDAY=-1FR');
    expect(ekRuleToRRule({ frequency: 'monthly', interval: 1, daysOfMonth: [1, -1] }, '2026-12-01')).toBe('FREQ=MONTHLY;BYMONTHDAY=1,-1');
  });

  it('writes UNTIL as a day for an all-day series and as the end of that day in UTC otherwise', () => {
    expect(ekRuleToRRule({ frequency: 'weekly', interval: 1, end: { until: '2027-03-01' } }, '2026-12-15')).toBe('FREQ=WEEKLY;UNTIL=20270301');
    expect(ekRuleToRRule({ frequency: 'weekly', interval: 1, end: { until: '2027-03-01' } }, '2026-12-15T12:30')).toBe('FREQ=WEEKLY;UNTIL=20270301T235959Z');
  });

  it('refuses what Blok does not expand: week days on a yearly rule, set positions', () => {
    expect(ekRuleToRRule({ frequency: 'yearly', interval: 1, daysOfWeek: [{ day: 2 }] }, '2026-12-15')).toBeNull();
    expect(ekRuleToRRule({ frequency: 'monthly', interval: 1, daysOfWeek: [{ day: 2 }], setPositions: [1] }, '2026-12-15')).toBeNull();
  });
});

describe('rruleToEkRule', () => {
  it('reads back what it wrote', () => {
    const rules: Array<[EkRecurrenceRule, string]> = [
      [{ frequency: 'weekly', interval: 1, daysOfWeek: [{ day: 3 }, { day: 5 }] }, '2026-12-15T12:30'],
      [{ frequency: 'daily', interval: 2, end: { count: 10 } }, '2026-12-15'],
      [{ frequency: 'monthly', interval: 1, daysOfWeek: [{ day: 6, week: -1 }] }, '2026-12-25'],
      [{ frequency: 'weekly', interval: 3, end: { until: '2027-03-01' } }, '2026-12-15T12:30'],
      [{ frequency: 'yearly', interval: 1 }, '2026-12-15'],
    ];

    for (const [rule, start] of rules) {
      const text = ekRuleToRRule(rule, start);

      expect(text === null ? null : rruleToEkRule(text)).toEqual(rule);
    }
  });

  it('ignores WKST and an RRULE: prefix', () => {
    expect(rruleToEkRule('RRULE:FREQ=WEEKLY;WKST=MO;BYDAY=MO')).toEqual({ frequency: 'weekly', interval: 1, daysOfWeek: [{ day: 2 }] });
  });

  it('refuses a rule Blok would not expand', () => {
    expect(rruleToEkRule('FREQ=HOURLY')).toBeNull();
    expect(rruleToEkRule('FREQ=WEEKLY;BYSETPOS=1')).toBeNull();
    expect(rruleToEkRule('FREQ=WEEKLY;COUNT=2;UNTIL=20270101')).toBeNull();
    expect(rruleToEkRule('FREQ=DAILY;BYMONTHDAY=3')).toBeNull();
  });
});

describe('occurrenceKey', () => {
  it('is the original start as a date-value part', () => {
    expect(occurrenceKey('2026-12-29T12:30', false)).toBe('2026-12-29T12:30');
    expect(occurrenceKey('2026-12-29T00:00', true)).toBe('2026-12-29');
  });
});
