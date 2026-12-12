/**
 * EKRecurrenceRule ↔ the RRULE text Blok stores in `data.recurrence[dateProp].rrule`
 * (branch feat/evenements-recurrents). Pure and not wired yet: the sync leaves
 * recurring events alone until that format lands. Only what Blok expands is
 * mapped (FREQ, INTERVAL, BYDAY, BYMONTHDAY, COUNT or UNTIL); anything else
 * gives null and the series stays as it is on both sides.
 */

export type EkFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/** EKRecurrenceRule as the native bridge sends it. `day` is EKWeekday: 1 = Sunday … 7 = Saturday. */
export interface EkRecurrenceRule {
  frequency: EkFrequency;
  interval: number;
  daysOfWeek?: Array<{ day: number; week?: number }>;
  daysOfMonth?: number[];
  /** EKRecurrenceRule.setPositions: Blok has no BYSETPOS. */
  setPositions?: number[];
  /** `until` is the local day of EKRecurrenceEnd.endDate. */
  end?: { count: number } | { until: string };
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const PARTS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'COUNT', 'UNTIL', 'WKST']);

/** The RRULE text for an EventKit rule, given the series start (a date-value part), or null. */
export const ekRuleToRRule = (rule: EkRecurrenceRule, start: string): string | null => {
  if ((rule.setPositions?.length ?? 0) > 0) return null;
  const byDay = rule.daysOfWeek ?? [];
  const byMonthDay = rule.daysOfMonth ?? [];

  if (byDay.length > 0 && rule.frequency !== 'weekly' && rule.frequency !== 'monthly') return null;
  if (byDay.some(day => day.week !== undefined && day.week !== 0 && rule.frequency !== 'monthly')) return null;
  if (byMonthDay.length > 0 && rule.frequency !== 'monthly') return null;
  if (byDay.some(day => day.day < 1 || day.day > 7)) return null;
  const parts = [`FREQ=${rule.frequency.toUpperCase()}`];

  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (byDay.length > 0) parts.push(`BYDAY=${byDay.map(day => `${day.week ? day.week : ''}${DAYS[day.day - 1]}`).join(',')}`);
  if (byMonthDay.length > 0) parts.push(`BYMONTHDAY=${byMonthDay.join(',')}`);
  if (rule.end !== undefined && 'count' in rule.end) parts.push(`COUNT=${rule.end.count}`);
  if (rule.end !== undefined && 'until' in rule.end) {
    const day = rule.end.until.slice(0, 10).replaceAll('-', '');

    parts.push(`UNTIL=${start.includes('T') ? `${day}T235959Z` : day}`);
  }

  return parts.join(';');
};

/** The EventKit rule for a stored RRULE text, or null when Blok would not expand it either. */
export const rruleToEkRule = (text: string): EkRecurrenceRule | null => {
  const fields = new Map<string, string>();

  for (const part of text.replace(/^RRULE:/i, '').split(';').filter(Boolean)) {
    const [key, value] = part.split('=');

    if (key === undefined || value === undefined || !PARTS.has(key.toUpperCase()) || fields.has(key.toUpperCase())) return null;
    fields.set(key.toUpperCase(), value.toUpperCase());
  }
  const frequency = fields.get('FREQ')?.toLowerCase();

  if (frequency !== 'daily' && frequency !== 'weekly' && frequency !== 'monthly' && frequency !== 'yearly') return null;
  if (fields.has('COUNT') && fields.has('UNTIL')) return null;
  const interval = fields.has('INTERVAL') ? Number(fields.get('INTERVAL')) : 1;

  if (!Number.isInteger(interval) || interval < 1) return null;
  const rule: EkRecurrenceRule = { frequency, interval };
  const byDay = fields.get('BYDAY');

  if (byDay !== undefined) {
    if (frequency !== 'weekly' && frequency !== 'monthly') return null;
    const days = byDay.split(',').map((item) => {
      const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(item);

      if (match === null || (match[1] !== undefined && frequency !== 'monthly')) return null;
      const week = match[1] === undefined ? undefined : Number(match[1]);

      return { day: DAYS.indexOf(match[2]) + 1, ...(week === undefined ? {} : { week }) };
    });

    if (days.some(day => day === null)) return null;
    rule.daysOfWeek = days as Array<{ day: number; week?: number }>;
  }
  const byMonthDay = fields.get('BYMONTHDAY');

  if (byMonthDay !== undefined) {
    if (frequency !== 'monthly') return null;
    const days = byMonthDay.split(',').map(Number);

    if (days.some(day => !Number.isInteger(day) || day === 0 || Math.abs(day) > 31)) return null;
    rule.daysOfMonth = days;
  }
  const count = fields.get('COUNT');
  const until = fields.get('UNTIL');

  if (count !== undefined) {
    const n = Number(count);

    if (!Number.isInteger(n) || n < 1) return null;
    rule.end = { count: n };
  }
  if (until !== undefined) {
    const match = /^(\d{4})(\d{2})(\d{2})(T\d{6}Z?)?$/.exec(until);

    if (match === null) return null;
    rule.end = { until: `${match[1]}-${match[2]}-${match[3]}` };
  }

  return rule;
};

/**
 * The key Blok files an occurrence under (`exdates`, `overrides`): its original
 * start as a date-value part. EventKit's occurrenceDate gives it for a detached
 * occurrence. EventKit lists no deleted occurrences, so exdates only go Blok → Apple.
 */
export const occurrenceKey = (originalStart: string, allDay: boolean): string => (allDay ? originalStart.slice(0, 10) : originalStart.slice(0, 16));
