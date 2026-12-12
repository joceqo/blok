import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppleCalendarSync } from './controller';
import { dateProperties, openAppleCalendarDialog, statusLine } from './dialog';
import type { AppleEventStore, DatabaseRowStore } from './types';

const events = (over: Partial<AppleEventStore> = {}): AppleEventStore => ({
  access: vi.fn(async () => 'authorized' as const),
  requestAccess: vi.fn(async () => true),
  calendars: vi.fn(async () => [
    { id: 'perso', title: 'Personnel', writable: true, source: 'iCloud' },
    { id: 'feries', title: 'Jours fériés', writable: false, source: 'Abonnements' },
    { id: 'essai', title: 'Blok essai', writable: true, source: 'iCloud' },
  ]),
  createCalendar: vi.fn(async (title: string) => ({ id: 'neuf', title, writable: true, source: 'iCloud' })),
  events: vi.fn(async () => []),
  find: vi.fn(async () => []),
  save: vi.fn(),
  remove: vi.fn(),
  ...over,
});
const rows = (): DatabaseRowStore => ({
  rows: vi.fn(async () => []), createRow: vi.fn(), updateRow: vi.fn(), deleteRow: vi.fn(), setExternalId: vi.fn(), close: vi.fn(async () => undefined),
});
const schema = [{ id: 'p-title', type: 'title', name: 'Nom' }, { id: 'p-date', type: 'date', name: 'Quand' }];
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-blok-testid="${id}"]`);

describe('dateProperties', () => {
  it('keeps only date properties', () => {
    expect(dateProperties(schema)).toEqual([{ id: 'p-date', name: 'Quand', type: 'date' }]);
    expect(dateProperties('rien')).toEqual([]);
  });
});

describe('statusLine', () => {
  it('says when it last ran, and the error if any', () => {
    const format = (at: number) => `t${at}`;

    expect(statusLine({ pairs: [], journal: [] }, false, format)).toBe('Pas encore synchronisée.');
    expect(statusLine({ pairs: [], journal: [], lastSync: 5 }, false, format)).toBe('Dernière synchro : t5');
    expect(statusLine({ pairs: [], journal: [], lastSync: 5, lastError: 'non' }, false, format)).toContain('Erreur : non');
    expect(statusLine({ pairs: [], journal: [] }, true, format)).toBe('Synchronisation en cours…');
  });
});

describe('openAppleCalendarDialog', () => {
  const persistence = { load: vi.fn(async () => []), save: vi.fn(async () => undefined) };

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('offers only writable calendars, and links the chosen one with the chosen date', async () => {
    const store = events();
    const sync = new AppleCalendarSync({ persistence, events: store, openRows: async () => rows() });
    const connect = vi.spyOn(sync, 'connect');

    openAppleCalendarDialog({ sync, events: store, databaseId: 'db', pageId: 'page-1', readSchema: async () => schema });
    await settle();
    const calendar = byTestId('apple-calendar-calendar') as HTMLSelectElement;

    expect([...calendar.options].map(option => option.value)).toEqual(['__new__', 'perso', 'essai']);
    calendar.value = 'essai';
    byTestId('apple-calendar-start')?.click();
    await settle();

    expect(connect).toHaveBeenCalledWith({ databaseId: 'db', pageId: 'page-1', datePropertyId: 'p-date', calendarId: 'essai', calendarTitle: 'Blok essai' });
    expect(store.createCalendar).not.toHaveBeenCalled();
    expect(byTestId('apple-calendar-stop')).not.toBeNull();
  });

  it('creates the “Blok” calendar when asked', async () => {
    const store = events();
    const sync = new AppleCalendarSync({ persistence, events: store, openRows: async () => rows() });

    openAppleCalendarDialog({ sync, events: store, databaseId: 'db', pageId: 'page-1', readSchema: async () => schema });
    await settle();
    byTestId('apple-calendar-start')?.click();
    await settle();

    expect(store.createCalendar).toHaveBeenCalledWith('Blok');
    expect(sync.link('db')?.config.calendarId).toBe('neuf');
  });

  it('asks macOS for access before anything else', async () => {
    const store = events({ access: vi.fn(async () => 'notDetermined' as const) });
    const sync = new AppleCalendarSync({ persistence, events: store, openRows: async () => rows() });

    openAppleCalendarDialog({ sync, events: store, databaseId: 'db', pageId: 'page-1', readSchema: async () => schema });
    await settle();
    byTestId('apple-calendar-allow')?.click();
    await settle();

    expect(store.requestAccess).toHaveBeenCalled();
    expect(store.calendars).not.toHaveBeenCalled();
  });

  it('stops a linked database', async () => {
    const store = events();
    const sync = new AppleCalendarSync({ persistence, events: store, openRows: async () => rows() });

    await sync.restore([{ config: { databaseId: 'db', pageId: 'page-1', datePropertyId: 'p-date', calendarId: 'essai', calendarTitle: 'Blok essai' }, state: { pairs: [], journal: [{ at: 1, kind: 'conflict', message: 'Conflit sur « Dentiste »' }] } }]);
    openAppleCalendarDialog({ sync, events: store, databaseId: 'db', pageId: 'page-1', readSchema: async () => schema });

    expect(document.body.textContent).toContain('Conflit sur « Dentiste »');
    byTestId('apple-calendar-stop')?.click();
    await settle();

    expect(sync.link('db')).toBeUndefined();
    expect(byTestId('apple-calendar-calendar')).not.toBeNull();
  });
});
