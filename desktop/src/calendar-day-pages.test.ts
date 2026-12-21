import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarDayPages } from './calendar-day-pages';
import type { DayEntry } from './day-pages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

describe('calendar day pages', () => {
  it('loads the chosen day and opens a page at the block that cites it', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const load = vi.fn(async () => [{ id: 'p', title: 'Planning', reasons: ['mentioned' as const], blockId: 'b' }]);
    const open = vi.fn();
    const root = createRoot(host);
    await act(async () => { root.render(createElement(CalendarDayPages, { day: new Date(2026, 11, 11), load, open })); });

    expect(load).toHaveBeenCalledWith('2026-12-11');
    host.querySelector<HTMLButtonElement>('[data-day-page="p"] button')?.click();
    expect(open).toHaveBeenCalledWith('p', 'b');
    act(() => root.unmount());
  });

  it('names the chosen day, and keeps the list in place while the next day loads', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const answers: Array<(entries: DayEntry[]) => void> = [];
    const load = vi.fn(() => new Promise<DayEntry[]>((resolve) => { answers.push(resolve); }));
    const root = createRoot(host);
    const show = (day: Date) => act(async () => { root.render(createElement(CalendarDayPages, { day, load, open: vi.fn() })); });

    await show(new Date(2026, 11, 12));
    expect(host.querySelector('h3')?.textContent).toBe('Samedi 12 décembre');
    expect(host.querySelector('[data-day-pages-loading]')).not.toBeNull();
    await act(async () => { answers[0]?.([{ id: 'p', title: 'Planning', reasons: ['created'] }]); });
    expect(host.querySelector('[data-day-pages-loading]')).toBeNull();

    await show(new Date(2026, 11, 13));
    expect(host.querySelector('h3')?.textContent).toBe('Dimanche 13 décembre');
    // No flash of « Chargement… »: yesterday's rows stay until today's arrive.
    expect(host.querySelector('[data-day-page="p"]')).not.toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => { answers[1]?.([]); });
    expect(host.querySelector('[data-day-page="p"]')).toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector('[data-day-pages-empty]')).not.toBeNull();
    act(() => root.unmount());
  });

  it('offers to create the day’s page when the day has none', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const create = vi.fn();
    const root = createRoot(host);
    await act(async () => { root.render(createElement(CalendarDayPages, { day: new Date(2026, 11, 12), load: async () => [], open: vi.fn(), create })); });

    host.querySelector<HTMLButtonElement>('[data-day-create]')?.click();
    expect(create).toHaveBeenCalledWith('2026-12-12');
    act(() => root.unmount());
  });
});
