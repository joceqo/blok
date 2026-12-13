import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseData, DatabaseRowData, DateRecurrence, PropertyDefinition } from '../../../../src/tools/database/types';
import { buildTool as buildHarnessTool, fakeRow, makeDoc, tableData } from './tier3-harness';
import type { Doc } from './tier3-harness';

vi.mock('../../../../src/blok', () => ({
  Blok: class MockBlok {
    readonly isReady = Promise.resolve();

    save(): Promise<{ blocks: never[] }> {
      return Promise.resolve({ blocks: [] });
    }

    destroy(): void {}
  },
}));

const built: Array<{ destroy: () => void }> = [];

const buildTool = (...args: Parameters<typeof buildHarnessTool>): ReturnType<typeof buildHarnessTool> => {
  const result = buildHarnessTool(...args);

  built.push(result.tool);

  return result;
};

const SCHEMA: PropertyDefinition[] = [
  { id: 'title', name: 'Name', type: 'title', position: 'a0' },
  { id: 'due', name: 'Due', type: 'date', position: 'a1' },
];

const calendarData = (): DatabaseData => tableData(SCHEMA, { type: 'calendar' });

/** Piscine, Tuesdays 12:30–13:30 from Oct 6, 2026, Paris: one row. */
const piscineDoc = (): { doc: Doc; data: () => DatabaseRowData } => {
  const row = fakeRow('piscine', 'db', { title: 'Piscine', due: '2026-10-06T12:30/2026-10-06T13:30' }, 'a0');
  const call = vi.mocked(row.block.call).getMockImplementation();

  row.data = { ...row.data, recurrence: { due: { rrule: 'FREQ=WEEKLY;BYDAY=TU', timeZone: 'Europe/Paris' } } };
  // The row tool's updateRecurrence: null removes one property's rule.
  vi.mocked(row.block.call).mockImplementation((method: string, param?: object) => {
    if (method === 'updateRecurrence') {
      const next = { ...row.data.recurrence, ...(param as Record<string, DateRecurrence | null>) };

      row.data = { ...row.data, recurrence: Object.fromEntries(Object.entries(next).filter((entry): entry is [string, DateRecurrence] => entry[1] !== null)) };
    }
    call?.(method, param);
  });

  return { doc: makeDoc([row]), data: () => row.data };
};

const occurrenceOn = (el: HTMLElement, day: string): HTMLElement | null =>
  [...el.querySelectorAll<HTMLElement>('[data-blok-database-calendar-event][data-row-id="piscine"]')]
    .find((node) => node.closest('[data-blok-database-calendar-day]')?.getAttribute('data-day') === day) ?? null;

const shownDays = (el: HTMLElement): string[] =>
  [...el.querySelectorAll<HTMLElement>('[data-blok-database-calendar-event][data-row-id="piscine"]')]
    .map((node) => node.closest('[data-blok-database-calendar-day]')?.getAttribute('data-day') ?? '');

const rect = (node: HTMLElement, left: number, top: number): void => {
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue({
    left, top, width: 100, height: 100, right: left + 100, bottom: top + 100, x: left, y: top, toJSON: () => ({}),
  });
};

/** 100px a day from the first shown day, Sunday Sep 27: Tue Oct 27 is column 2 of week row 4. */
const layOut = (el: HTMLElement): void => {
  [...el.querySelectorAll<HTMLElement>('[data-blok-database-calendar-day]')].forEach((node, i) => rect(node, (i % 7) * 100, Math.floor(i / 7) * 100));
};

const pointer = (type: string, target: EventTarget, x: number, y: number): void => {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1 }));
};

const dragOct27ToWednesday = (el: HTMLElement): void => {
  layOut(el);
  const source = occurrenceOn(el, '2026-10-27');

  if (source === null) throw new Error('no occurrence on Oct 27');
  pointer('pointerdown', source, 250, 410);
  pointer('pointermove', document, 350, 410);
  pointer('pointerup', document, 350, 410);
};

const menuItem = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-blok-popover-item][data-blok-item-name="${name}"]`);

describe('DatabaseTool — repeating dates on the calendar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 20, 12));
  });

  afterEach(() => {
    built.splice(0).forEach((tool) => tool.destroy());
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('draws every Tuesday of the month from one row', () => {
    const { doc } = piscineDoc();
    const { el } = buildTool(doc, {}, calendarData());

    expect(shownDays(el)).toEqual(['2026-10-06', '2026-10-13', '2026-10-20', '2026-10-27']);
  });

  it('a right-click on an occurrence offers to delete that one only: an EXDATE, the rest stays', () => {
    const { doc, data } = piscineDoc();
    const { el } = buildTool(doc, {}, calendarData());

    occurrenceOn(el, '2026-10-13')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 220 }));
    menuItem('database-row-cancel-occurrence')?.click();

    expect(data().recurrence?.due.exdates).toEqual({ '2026-10-13T12:30': true });
    expect(shownDays(el)).toEqual(['2026-10-06', '2026-10-20', '2026-10-27']);
  });

  it('a right-click on a row that does not repeat has no occurrence item', () => {
    const doc = makeDoc([fakeRow('once', 'db', { title: 'Once', due: '2026-10-20' }, 'a0')]);
    const { el } = buildTool(doc, {}, calendarData());

    el.querySelector('[data-blok-database-calendar-event]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

    expect(menuItem('database-row-delete')).not.toBeNull();
    expect(menuItem('database-row-cancel-occurrence')).toBeNull();
  });

  it('a dropped occurrence asks "this one or the series"; this one stores a RECURRENCE-ID and leaves the row date', () => {
    const { doc, data } = piscineDoc();
    const { el } = buildTool(doc, {}, calendarData());

    dragOct27ToWednesday(el);
    expect(menuItem('database-occurrence-series')).not.toBeNull();
    menuItem('database-occurrence-this')?.click();

    expect(data().recurrence?.due.overrides).toEqual({ '2026-10-27T12:30': '2026-10-28T12:30/2026-10-28T13:30' });
    expect(data().properties.due).toBe('2026-10-06T12:30/2026-10-06T13:30');
    expect(shownDays(el)).toEqual(['2026-10-06', '2026-10-13', '2026-10-20', '2026-10-28']);
  });

  it('"the whole series" moves the first date by the same days, and the rule follows to Wednesday', () => {
    const { doc, data } = piscineDoc();
    const { el } = buildTool(doc, {}, calendarData());

    dragOct27ToWednesday(el);
    menuItem('database-occurrence-series')?.click();

    expect(data().properties.due).toBe('2026-10-07T12:30/2026-10-07T13:30');
    expect(data().recurrence?.due.rrule).toBe('FREQ=WEEKLY;BYDAY=WE');
    expect(shownDays(el)).toEqual(['2026-10-07', '2026-10-14', '2026-10-21', '2026-10-28']);
  });
});
