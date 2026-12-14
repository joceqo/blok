import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayHeading, loadDayPages, renderDayPages, type DayEntry } from './day-pages';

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

    const reason = (id: string) => list.querySelector(`[data-day-page="${id}"] [data-day-page-reason]`)?.textContent;

    expect(reason('planning')).toBe('Mention');
    // One reason, the strongest: a page made that day was of course edited that day.
    expect(reason('devis')).toBe('Créée');
    expect(reason('dated')).toBe('Page du jour');
  });

  it('names the base a dated row comes from', () => {
    const list = renderDayPages([{ id: 'moi', title: 'Samedi 12', reasons: ['row'], rowId: 'r', base: 'Journal perso' }, entries[2]!], () => {});

    expect(list.querySelector('[data-day-page="r"] [data-day-page-reason]')?.textContent).toBe('Journal perso');
    expect(list.querySelector('[data-day-page="r1"] [data-day-page-reason]')?.textContent).toBe('Base de données');
  });

  it('keeps the title and the reason in separate boxes, with the icon in its own', () => {
    const list = renderDayPages([
      { id: 'a', title: 'YoClicky — test', icon: '🧪', reasons: ['created'] },
      { id: 'b', title: 'Sans emoji', reasons: ['created'] },
      { id: 'c', title: 'Image distante', icon: 'https://example.test/i.png', reasons: ['created'] },
      { id: 'd', title: '', reasons: ['edited'] },
    ], () => {});
    const part = (id: string, name: string) => list.querySelector(`[data-day-page="${id}"] [data-day-page-${name}]`);

    expect(part('a', 'title')?.textContent).toBe('YoClicky — test');
    expect(part('a', 'reason')?.textContent).toBe('Créée');
    expect(part('a', 'icon')?.textContent).toBe('🧪');
    expect(part('b', 'icon')?.querySelector('svg')).not.toBeNull();
    // A remote image is not fetched for a one-line list: the default page icon stands in.
    expect(part('c', 'icon')?.querySelector('svg')).not.toBeNull();
    expect(part('c', 'icon')?.textContent?.trim()).toBe('');
    expect(part('d', 'title')?.textContent).toBe('Sans titre');
  });

  it('puts the day’s own pages under « Journal » and the rest under « Aussi ce jour-là »', () => {
    const list = renderDayPages(entries, () => {});
    const group = (name: string) => list.querySelector(`[data-day-pages-group="${name}"]`);
    const ids = (name: string) => [...(group(name)?.querySelectorAll('[data-day-page]') ?? [])].map((item) => item.getAttribute('data-day-page'));

    expect(group('own')?.querySelector('[data-day-pages-label]')?.textContent).toBe('Journal');
    expect(ids('own')).toEqual(['r1', 'dated']);
    expect(group('others')?.querySelector('[data-day-pages-label]')?.textContent).toBe('Aussi ce jour-là');
    // What cites the day comes before what was merely written that day.
    expect(ids('others')).toEqual(['planning', 'devis', 'edited']);
  });

  it('drops the second label when the day has no page of its own', () => {
    const list = renderDayPages([entries[0]!, entries[3]!], () => {});

    expect(list.querySelector('[data-day-pages-label]')).toBeNull();
    expect(list.querySelector('[data-day-create]')).toBeNull();
  });

  it('folds the merely created or edited pages past five, and unfolds them on request', () => {
    const many: DayEntry[] = [
      { id: 'cite', title: 'Cite le jour', reasons: ['mentioned'], blockId: 'b' },
      ...Array.from({ length: 8 }, (_, index): DayEntry => ({ id: 'p' + index, title: 'Page ' + index, reasons: ['created'] })),
    ];
    const list = renderDayPages(many, () => {});
    document.body.append(list);
    const shown = () => [...list.querySelectorAll<HTMLElement>('[data-day-page]')].filter((item) => !item.hidden).map((item) => item.getAttribute('data-day-page'));
    const more = list.querySelector<HTMLButtonElement>('[data-day-pages-more]');

    expect(shown()).toEqual(['cite', 'p0', 'p1', 'p2', 'p3', 'p4']);
    expect(more?.textContent).toBe('Afficher les 3 autres');
    expect(more?.getAttribute('aria-expanded')).toBe('false');
    more?.click();
    expect(shown()).toHaveLength(9);
    expect(list.querySelector('[data-day-pages-more]')).toBeNull();
    // Focus does not fall to the body when its button goes away.
    expect(document.activeElement?.closest('[data-day-page]')?.getAttribute('data-day-page')).toBe('p5');
  });

  it('does not fold for a single hidden page', () => {
    const six = Array.from({ length: 6 }, (_, index): DayEntry => ({ id: 'p' + index, title: 'Page ' + index, reasons: ['edited'] }));
    const list = renderDayPages(six, () => {});

    expect(list.querySelector('[data-day-pages-more]')).toBeNull();
    expect([...list.querySelectorAll<HTMLElement>('[data-day-page]')].every((item) => !item.hidden)).toBe(true);
  });

  it('offers the day’s page in the « Journal » group when the day has none', () => {
    const create = vi.fn();
    const list = renderDayPages([entries[0]!], () => {}, create);
    const button = list.querySelector<HTMLButtonElement>('[data-day-pages-group="own"] [data-day-create]');

    expect(list.querySelector('[data-day-pages-group="own"] [data-day-pages-label]')?.textContent).toBe('Journal');
    expect(list.querySelector('[data-day-pages-group="others"] [data-day-pages-label]')?.textContent).toBe('Aussi ce jour-là');
    button?.click();
    expect(create).toHaveBeenCalledTimes(1);
    expect(renderDayPages(entries, () => {}, create).querySelector('[data-day-create]')).toBeNull();
  });

  it('writes the day out in the reader’s language', () => {
    expect(dayHeading('2026-12-12')).toBe('Samedi 12 décembre');
    expect(dayHeading('2026-12-12', true)).toBe('Samedi 12 décembre 2026');
  });

  it('shows a sentence instead of an empty list', () => {
    const list = renderDayPages([], () => {});

    expect(list.querySelector('[data-day-pages-empty]')?.textContent).toBe('Aucune page ce jour-là.');
    expect(list.querySelector('[data-day-page]')).toBeNull();
  });
});

describe('day dialog', () => {
  it('lists the day and offers to create its page when none exists', async () => {
    const { openDayDialog } = await import('./day-pages');
    const create = vi.fn();
    const dialog = openDayDialog('2026-12-11', async () => [entries[0]!], () => {}, create);
    await vi.waitFor(() => expect(document.querySelector('[data-day-page="edited"]')).not.toBeNull());
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent === 'Créer la page de ce jour');

    expect(document.querySelector('[data-navigation-heading]')?.textContent).toBe('Vendredi 11 décembre 2026');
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
