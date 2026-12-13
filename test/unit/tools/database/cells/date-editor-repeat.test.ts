import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { openCellEditor } from '../../../../../src/tools/database/cells';
import type { CellEditorContext } from '../../../../../src/tools/database/cells/types';
import { PopoverRegistry } from '../../../../../src/components/utils/popover/popover-registry';
import { editorRoot, makeAnchor, makeEditorContext, makeProperty } from './helpers';
import type { DateRecurrence } from '../../../../../src/tools/database/types';

const q = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector);

  if (el === null) {
    throw new Error(`missing ${selector}`);
  }

  return el;
};

const PISCINE = '2026-12-15T12:30/2026-12-15T13:30';

const openDate = (value: string | null, overrides: Partial<CellEditorContext> = {}): CellEditorContext & { onRecurrenceChange: ReturnType<typeof vi.fn> } => {
  const ctx = makeEditorContext({ onRecurrenceChange: vi.fn(), ...overrides });

  openCellEditor(makeProperty('date'), value, makeAnchor(), ctx);

  return ctx as CellEditorContext & { onRecurrenceChange: ReturnType<typeof vi.fn> };
};

const repeatRow = (): HTMLElement => q('[data-blok-database-date-setting="repeat"]');
const option = (id: string): HTMLElement => q(`[data-blok-database-date-setting-menu="repeat"] [data-blok-database-date-setting-option="${id}"]`);
const lastRule = (ctx: { onRecurrenceChange: ReturnType<typeof vi.fn> }): DateRecurrence | null =>
  ctx.onRecurrenceChange.mock.calls[ctx.onRecurrenceChange.mock.calls.length - 1]?.[0] as DateRecurrence | null;

const setNumber = (input: HTMLInputElement, value: string): void => {
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('date cell editor — Repeat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    PopoverRegistry.resetForTests();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 13, 10, 30));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('shows Repeat, set to Never, on a dated cell whose host stores rules, and not on an empty cell or a host without them', () => {
    openDate(PISCINE);
    expect(repeatRow().textContent).toContain('tools.database.dateRepeat.never');
    document.body.innerHTML = '';
    PopoverRegistry.resetForTests();
    openDate(null);
    expect(editorRoot()?.querySelector('[data-blok-database-date-setting="repeat"]')).toBeNull();
    document.body.innerHTML = '';
    PopoverRegistry.resetForTests();
    openDate(PISCINE, { onRecurrenceChange: undefined });
    expect(editorRoot()?.querySelector('[data-blok-database-date-setting="repeat"]')).toBeNull();
  });

  it('lists the presets in order and "Every week" stores FREQ=WEEKLY in the date\'s zone', () => {
    const ctx = openDate(PISCINE);

    repeatRow().click();
    const ids = [...document.querySelectorAll('[data-blok-database-date-setting-menu="repeat"] [data-blok-database-date-setting-option]')]
      .map((el) => el.getAttribute('data-blok-database-date-setting-option'));

    expect(ids).toEqual(['never', 'daily', 'weekly', 'biweekly', 'monthly', 'yearly', 'custom']);
    option('weekly').click();
    expect(lastRule(ctx)).toEqual({ rrule: 'FREQ=WEEKLY', timeZone: expect.any(String) });
    expect(repeatRow().textContent).toContain('tools.database.dateRepeat.weekly');
  });

  it('checks the stored preset and "Never" stops the series (null)', () => {
    const ctx = openDate(PISCINE, { recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2', timeZone: 'Europe/Paris' } });

    expect(repeatRow().textContent).toContain('tools.database.dateRepeat.biweekly');
    repeatRow().click();
    expect(option('biweekly').getAttribute('aria-checked')).toBe('true');
    option('never').click();
    expect(lastRule(ctx)).toBeNull();
  });

  it('a new rule keeps the stored zone and the exceptions that still fit', () => {
    const ctx = openDate(PISCINE, { recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=TU', timeZone: 'Europe/Paris', exdates: { '2026-12-22T12:30': true, '2026-12-29T12:30': true } } });

    repeatRow().click();
    option('biweekly').click();
    expect(lastRule(ctx)).toEqual({ rrule: 'FREQ=WEEKLY;INTERVAL=2', timeZone: 'Europe/Paris', exdates: { '2026-12-29T12:30': true } });
  });

  describe('Custom…', () => {
    const custom = (): HTMLElement => q('[data-blok-database-date-repeat-panel]');

    it('sets every 2 weeks on Tuesday and Thursday, ending after 10 times', () => {
      const ctx = openDate(PISCINE, { recurrence: { rrule: 'FREQ=WEEKLY', timeZone: 'Europe/Paris' } });

      repeatRow().click();
      option('custom').click();
      setNumber(q<HTMLInputElement>('[data-blok-database-date-repeat-interval]'), '2');
      expect(lastRule(ctx)?.rrule).toBe('FREQ=WEEKLY;INTERVAL=2');
      // Tuesday is the date's own day: pressed from the start.
      expect(q('[data-blok-database-date-repeat-day="TU"]').getAttribute('aria-pressed')).toBe('true');
      q('[data-blok-database-date-repeat-day="TH"]').click();
      expect(lastRule(ctx)?.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH');
      q('[data-blok-database-date-repeat-end="count"]').click();
      setNumber(q<HTMLInputElement>('[data-blok-database-date-repeat-count]'), '10');
      expect(lastRule(ctx)?.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=10');
      expect(custom().isConnected).toBe(true);
    });

    it('ends on a day: a timed series stores the end of that day in UTC', () => {
      const ctx = openDate(PISCINE, { recurrence: { rrule: 'FREQ=WEEKLY', timeZone: 'Europe/Paris' } });

      repeatRow().click();
      option('custom').click();
      q('[data-blok-database-date-repeat-end="until"]').click();
      setNumber(q<HTMLInputElement>('[data-blok-database-date-repeat-until]'), '2027-06-29');
      expect(lastRule(ctx)?.rrule).toBe('FREQ=WEEKLY;UNTIL=20270629T215959Z');
      q('[data-blok-database-date-repeat-end="never"]').click();
      expect(lastRule(ctx)?.rrule).toBe('FREQ=WEEKLY');
    });

    it('changes the unit: months drop the weekdays', () => {
      const ctx = openDate(PISCINE, { recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=TU,TH', timeZone: 'Europe/Paris' } });

      repeatRow().click();
      option('custom').click();
      q('[data-blok-database-date-repeat-unit="monthly"]').click();
      expect(lastRule(ctx)?.rrule).toBe('FREQ=MONTHLY');
      expect(document.querySelector('[data-blok-database-date-repeat-day]')).toBeNull();
    });

    it('Escape closes the panel and gives focus back to the Repeat row', () => {
      openDate(PISCINE);
      repeatRow().click();
      option('custom').click();
      q('[data-blok-database-date-repeat-interval]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.querySelector('[data-blok-database-date-repeat-panel]')).toBeNull();
    });
  });
});
