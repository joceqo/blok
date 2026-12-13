/**
 * Repeating dates (RFC 5545): one row, its rule stored beside its date, every
 * occurrence drawn by the calendar and none written. "Piscine, every Tuesday
 * 12:30–13:30, Europe/Paris", with one Tuesday cancelled and one moved to 13:00.
 */

import type { Locator, Page } from '@playwright/test';

import type { Blok, OutputBlockData } from '@/types';
import { ensureBlokBundleBuilt } from '../helpers/ensure-build';
import { expect, gotoTestPage, test } from '../helpers/shared-page';

declare global {
  interface Window {
    Blok: new (...args: unknown[]) => Blok;
    blokInstance?: Blok;
    BlokDatabase: unknown;
    BlokDatabaseRow: unknown;
  }
}

const SHOT = process.env.BLOK_RECURRENCE_SHOT;

const blocks = (recurrence: Record<string, unknown> | undefined, viewType = 'calendar'): OutputBlockData[] => [
  {
    id: 'db-1',
    type: 'database',
    data: {
      title: 'Agenda',
      schema: [
        { id: 'p-title', name: 'Name', type: 'title', position: 'a0' },
        { id: 'p-when', name: 'Quand', type: 'date', position: 'a1', date: { timeFormat: '24_hour' } },
      ],
      views: [{ id: 'v1', name: 'Calendrier', type: viewType, position: 'a0', sorts: [], filters: [], visibleProperties: ['p-when'] }],
      activeViewId: 'v1',
    },
    content: ['r1'],
  },
  {
    id: 'r1',
    type: 'database-row',
    parent: 'db-1',
    data: {
      position: 'a0',
      title: 'Piscine',
      properties: { 'p-title': 'Piscine', 'p-when': '2026-12-01T12:30/2026-12-01T13:30' },
      ...(recurrence === undefined ? {} : { recurrence: { 'p-when': recurrence } }),
    },
  },
] as OutputBlockData[];

const mount = async (page: Page, input: OutputBlockData[]): Promise<void> => {
  await page.evaluate(async (data) => {
    await window.blokInstance?.destroy?.();
    document.getElementById('blok')?.remove();
    const holder = document.createElement('div');

    holder.id = 'blok';
    holder.style.cssText = 'max-width:1100px;margin:40px auto 0';
    document.body.appendChild(holder);
    window.blokInstance = new window.Blok({
      holder,
      data: { blocks: data },
      tools: {
        database: { class: window.BlokDatabase },
        'database-row': { class: window.BlokDatabaseRow },
      },
    });
    await window.blokInstance.isReady;
  }, input);
};

const piscineEvents = (page: Page): Locator => page.locator('[data-blok-database-calendar-event][data-row-id="r1"]');

const daysOf = (events: Locator): Promise<string[]> => events.evaluateAll((els) =>
  els.map((el) => el.closest('[data-blok-database-calendar-day]')?.getAttribute('data-day') ?? ''));

/** The row's saved data, as the editor would persist it. */
const savedRow = (page: Page): Promise<Record<string, unknown> | undefined> => page.evaluate(async () => {
  const saved = await window.blokInstance?.save();

  return saved?.blocks.find((block) => block.id === 'r1')?.data as Record<string, unknown> | undefined;
});

test.beforeAll(ensureBlokBundleBuilt);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.clock.setFixedTime(new Date(2026, 11, 13, 10));
  await gotoTestPage(page);
  await page.waitForFunction(() => typeof window.Blok === 'function');
});

test.describe('repeating dates', () => {
  test('the calendar draws every Tuesday of the piscine from one row, without the cancelled one, the moved one at 13:00', async ({ page }) => {
    await mount(page, blocks({
      rrule: 'FREQ=WEEKLY;BYDAY=TU',
      timeZone: 'Europe/Paris',
      exdates: { '2026-12-15T12:30': true },
      overrides: { '2026-12-22T12:30': '2026-12-22T13:00/2026-12-22T14:00' },
    }));

    await expect(piscineEvents(page)).toHaveCount(5);
    expect(await daysOf(piscineEvents(page))).toEqual(['2026-12-01', '2026-12-08', '2026-12-22', '2026-12-29', '2027-01-05']);
    await expect(piscineEvents(page).nth(2)).toHaveAttribute('data-occurrence-moved', '');
    await expect(piscineEvents(page).nth(2)).toContainText('13:00');
    await expect(piscineEvents(page).nth(1)).toContainText('12:30');
    // Nothing was written: one row, its date still the first Tuesday.
    expect((await savedRow(page))?.properties).toEqual({ 'p-title': 'Piscine', 'p-when': '2026-12-01T12:30/2026-12-01T13:30' });
    if (SHOT !== undefined) {
      await page.locator('[data-blok-database-calendar-grid]').screenshot({ path: SHOT });
    }
  });

  test('Repeat › Every week in the date picker stores one rule, and the calendar fills the month', async ({ page }) => {
    await mount(page, blocks(undefined, 'table'));
    await page.locator('[data-blok-database-table-row][data-row-id="r1"] [role="gridcell"][data-property-id="p-when"]').click();
    await page.locator('[data-blok-database-date-setting="repeat"]').click();
    await expect(page.locator('[data-blok-database-date-setting-menu="repeat"] [role="menuitemradio"]')).toHaveCount(7);
    await page.locator('[data-blok-database-date-setting-menu="repeat"] [data-blok-database-date-setting-option="weekly"]').click();
    await expect(page.locator('[data-blok-database-date-setting="repeat"]')).toContainText('Every week');
    await page.keyboard.press('Escape');

    const recurrence = (await savedRow(page))?.recurrence as Record<string, { rrule: string }> | undefined;

    expect(recurrence?.['p-when'].rrule).toBe('FREQ=WEEKLY');
  });

  test('Custom…: every 2 weeks, ending after 3 times', async ({ page }) => {
    await mount(page, blocks({ rrule: 'FREQ=WEEKLY', timeZone: 'Europe/Paris' }, 'table'));
    await page.locator('[data-blok-database-table-row][data-row-id="r1"] [role="gridcell"][data-property-id="p-when"]').click();
    await page.locator('[data-blok-database-date-setting="repeat"]').click();
    await page.locator('[data-blok-database-date-setting-menu="repeat"] [data-blok-database-date-setting-option="custom"]').click();
    const panel = page.locator('[data-blok-database-date-repeat-panel]');

    await expect(panel).toBeVisible();
    await panel.locator('[data-blok-database-date-repeat-interval]').fill('2');
    await panel.locator('[data-blok-database-date-repeat-interval]').press('Tab');
    await panel.locator('[data-blok-database-date-repeat-end="count"]').click();
    await panel.locator('[data-blok-database-date-repeat-count]').fill('3');
    await panel.locator('[data-blok-database-date-repeat-count]').press('Tab');
    await expect.poll(async () => ((await savedRow(page))?.recurrence as Record<string, { rrule: string }> | undefined)?.['p-when'].rrule)
      .toBe('FREQ=WEEKLY;INTERVAL=2;COUNT=3');
  });

  test('a dragged occurrence asks "This event / All events"; This event stores a RECURRENCE-ID', async ({ page }) => {
    await mount(page, blocks({ rrule: 'FREQ=WEEKLY;BYDAY=TU', timeZone: 'Europe/Paris' }));
    const source = piscineEvents(page).nth(1);
    const target = page.locator('[data-blok-database-calendar-day][data-day="2026-12-10"]');
    const from = await source.boundingBox();
    const to = await target.boundingBox();

    if (from === null || to === null) throw new Error('no layout');
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('[data-blok-item-name="database-occurrence-series"]')).toBeVisible();
    await page.locator('[data-blok-item-name="database-occurrence-this"]').click();

    await expect.poll(async () => ((await savedRow(page))?.recurrence as Record<string, { overrides?: Record<string, string> }> | undefined)?.['p-when'].overrides)
      .toEqual({ '2026-12-08T12:30': '2026-12-10T12:30/2026-12-10T13:30' });
    expect(await daysOf(piscineEvents(page))).toContain('2026-12-10');
  });
});
