import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mountCalendarSources } from './calendar-sources';
import type { CalendarStore } from './calendar-store';

const calendars = [
  {id: 'jocelin.queau@nexenture.fr', title: 'jocelin.queau@nexenture.fr', color: '#9fe1e7', primary: true},
  {id: 'fr.french#holiday@group.v.calendar.google.com', title: 'Jours fériés', color: '#16a765', primary: false},
  {id: 'romain@nexenture.fr', title: 'Travail', color: '#fa573c', primary: false, busyOnly: true},
];

function storeWithGoogle() {
  const request = vi.fn(async (path: string) => {
    if (path.endsWith('/google/status')) return {configured: true, connected: true};
    if (path.endsWith('/google/calendars')) return {calendars};
    if (path.endsWith('/members')) return {members: [], sharing: false};
    if (path.endsWith('/feeds')) return {feeds: []};
    return {};
  });
  return {
    remote: {client: {request}, base: '/api/workspaces/local/calendar', preferenceKey: 'test-key'},
  } as unknown as CalendarStore;
}

describe('calendar sources — Google account model', () => {
  beforeEach(() => localStorage.clear());

  it('exposes every calendar of the account, shared ones included, under the account address', async () => {
    const panel = mountCalendarSources(document.createElement('div'), storeWithGoogle(), () => {});
    await vi.waitFor(() => expect(panel.sources()).toHaveLength(3));
    // The primary calendar's id IS the account address: no extra server call.
    expect(panel.sources().every(source => source.account === 'jocelin.queau@nexenture.fr')).toBe(true);
    expect(panel.sources().map(source => source.label)).toEqual([
      'jocelin.queau@nexenture.fr', 'Jours fériés', 'Travail · Disponibilités',
    ]);
    // Only the primary calendar shows by default — which is why a busy primary
    // calendar makes a freshly connected account look empty.
    expect(panel.sources().map(source => source.visible)).toEqual([true, false, false]);
    expect(panel.sources()[1]!.color).toBe('#16a765');
    panel.destroy();
  });

  it('shows and hides a shared calendar, and reports the change', async () => {
    const changed = vi.fn();
    const panel = mountCalendarSources(document.createElement('div'), storeWithGoogle(), changed);
    await vi.waitFor(() => expect(panel.sources()).toHaveLength(3));
    const shared = panel.sources().find(source => source.label.startsWith('Travail'))!;
    panel.setVisible(shared.key, true);
    expect(panel.sources().find(source => source.key === shared.key)?.visible).toBe(true);
    expect(changed).toHaveBeenCalled();
    panel.setVisible(shared.key, false);
    expect(panel.sources().find(source => source.key === shared.key)?.visible).toBe(false);
    panel.destroy();
  });
});

function storeWith(status: {configured: boolean; connected: boolean},
                   members: {id: string; name: string}[] = [], sharing = false,
                   failing: string[] = []) {
  const request = vi.fn(async (path: string) => {
    if (failing.some(part => path.includes(part))) throw new Error('indisponible');
    if (path.endsWith('/google/status')) return status;
    if (path.endsWith('/google/calendars')) return {calendars};
    if (path.endsWith('/members')) return {members, sharing};
    if (path.endsWith('/feeds')) return {feeds: []};
    return {};
  });
  return {
    remote: {client: {request}, base: '/api/workspaces/local/calendar', preferenceKey: 'test-key'},
  } as unknown as CalendarStore;
}
const groupNames = (host: HTMLElement) =>
  [...host.querySelectorAll('section')].map(section => section.dataset.calendarGroup);
/** The panel renders once from its defaults, then calls back once loaded. */
async function loaded(store: CalendarStore) {
  const host = document.createElement('div');
  const changed = vi.fn();
  const panel = mountCalendarSources(host, store, changed);
  await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  return {host, panel};
}

describe('calendar sources — a section earns its place', () => {
  beforeEach(() => localStorage.clear());

  // A workspace whose server carries no Google credentials can do nothing with
  // a "Google Agenda" heading: the panel that hosts this one already says the
  // connection is configured on the server, three centimetres higher.
  it('leaves out the Google section when the server has not configured it', async () => {
    const {host, panel} = await loaded(storeWith({configured: false, connected: false}));
    expect(groupNames(host)).not.toContain('google');
    expect(host.textContent).not.toContain('Connexion à configurer sur le serveur.');
    expect(groupNames(host)).toContain('feeds');
    panel.destroy();
  });

  it('keeps the Google section as soon as the server offers the connection', async () => {
    const {host, panel} = await loaded(storeWith({configured: true, connected: false}));
    expect(groupNames(host)).toContain('google');
    expect(host.textContent).toContain('Connecter Google');
    panel.destroy();
  });

  // Alone in a workspace, with no account connected, there is neither a
  // colleague to read nor free/busy of one's own to offer.
  it('leaves out the team section when nobody shares and there is nothing to share', async () => {
    const {host, panel} = await loaded(storeWith({configured: false, connected: false}));
    expect(groupNames(host)).not.toContain('team');
    expect(host.textContent).not.toContain('Aucun agenda partagé.');
    panel.destroy();
  });

  it('keeps the team section when a connected account can offer its free/busy', async () => {
    const {host, panel} = await loaded(storeWith({configured: true, connected: true}));
    expect(groupNames(host)).toContain('team');
    expect(host.textContent).toContain('Partager mes créneaux occupés');
    panel.destroy();
  });

  it('keeps the team section when a colleague shares a calendar', async () => {
    const {host, panel} = await loaded(
      storeWith({configured: false, connected: false}, [{id: 'romain', name: 'Romain'}]));
    expect(groupNames(host)).toContain('team');
    expect(host.textContent).toContain('Romain');
    panel.destroy();
  });

  // The panel reloads on focus and every five minutes, so the button is noise
  // until a source actually fails — then it is the only way back.
  it('offers Actualiser only once a source has failed', async () => {
    const fine = await loaded(storeWith({configured: true, connected: true}));
    expect(fine.host.textContent).not.toContain('Actualiser');
    fine.panel.destroy();

    const broken = await loaded(storeWith({configured: true, connected: true}, [], false, ['/feeds']));
    expect(broken.host.textContent).toContain('Actualiser');
    broken.panel.destroy();
  });
});
