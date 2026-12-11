import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarDayPages } from './calendar-day-pages';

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
});
