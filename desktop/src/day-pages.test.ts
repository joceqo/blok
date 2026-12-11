import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDayPages, renderDayPages, type DayEntry } from './day-pages';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const entries: DayEntry[] = [
  { id: 'edited', title: 'Notes Linux', reasons: ['edited'] },
  { id: 'planning', title: 'Planning', reasons: ['mentioned'], blockId: 'b1' },
  { id: 'moi', title: 'Jeudi 11 décembre 2026', reasons: ['row'], rowId: 'r1' },
  { id: 'devis', title: 'Devis', reasons: ['created', 'edited'] },
  { id: 'dated', title: '@11 décembre 2026', reasons: ['dated'] },
];

describe('day pages', () => {
  it('asks the server for one day in the reader zone and puts the day’s own pages first', async () => {
    const request = vi.fn(async () => ({ days: { '2026-12-11': entries } }));
    const day = await loadDayPages(request, '2026-12-11', 'Europe/Paris');

    expect(request).toHaveBeenCalledWith('GET', '/days?from=2026-12-11&to=2026-12-11&tz=Europe%2FParis');
    expect(day.map((entry) => entry.id)).toEqual(['moi', 'dated', 'planning', 'devis', 'edited']);
  });

  it('gives an empty day when the server has nothing for it', async () => {
    expect(await loadDayPages(async () => ({ days: {} }), '2026-12-12', 'UTC')).toEqual([]);
  });

  it('opens a mention at its block and a journal row at its row', () => {
    const open = vi.fn();
    const list = renderDayPages(entries, open);
    document.body.append(list);
    const buttons = [...list.querySelectorAll('button')];

    buttons.find((button) => button.textContent?.includes('Planning'))?.click();
    buttons.find((button) => button.textContent?.includes('Jeudi'))?.click();
    buttons.find((button) => button.textContent?.includes('Devis'))?.click();

    expect(open.mock.calls).toEqual([['planning', 'b1'], ['moi', 'r1'], ['devis', undefined]]);
  });

  it('says why each page belongs to the day', () => {
    const list = renderDayPages(entries, () => {});

    expect(list.querySelector('[data-day-page="planning"]')?.textContent).toContain('Mentionne ce jour');
    expect(list.querySelector('[data-day-page="devis"]')?.textContent).toContain('Créée');
  });

  it('shows a sentence instead of an empty list', () => {
    expect(renderDayPages([], () => {}).textContent).toContain('Aucune page ce jour-là');
  });
});

describe('day dialog', () => {
  it('lists the day and offers to create its page when none exists', async () => {
    const { openDayDialog } = await import('./day-pages');
    const create = vi.fn();
    const dialog = openDayDialog('2026-12-11', async () => [entries[0]!], () => {}, create);
    await vi.waitFor(() => expect(document.querySelector('[data-day-page="edited"]')).not.toBeNull());
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent === 'Créer la page de ce jour');

    button?.click();
    expect(create).toHaveBeenCalledWith('2026-12-11');
    dialog.close();
  });

  it('does not offer a second page for a day that already has one', async () => {
    const { openDayDialog } = await import('./day-pages');
    const dialog = openDayDialog('2026-12-11', async () => entries, () => {}, vi.fn());
    await vi.waitFor(() => expect(document.querySelector('[data-day-page="r1"]')).not.toBeNull());

    expect([...document.querySelectorAll('button')].some((item) => item.textContent === 'Créer la page de ce jour')).toBe(false);
    dialog.close();
  });
});
