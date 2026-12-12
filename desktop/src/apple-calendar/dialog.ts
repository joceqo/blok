import { openModalDialog } from '@blok/modal-dialog';
import { shellText } from '../shell-i18n';
import type { AppleCalendarSync } from './controller';
import type { LinkConfig, LinkState } from './engine';
import type { AppleCalendarInfo, AppleEventStore } from './types';
import './dialog.css';

export interface DatabaseProperty { id: string; name: string; type: string }

/** The properties an event can take its date from. */
export const dateProperties = (schema: unknown): DatabaseProperty[] =>
  (Array.isArray(schema) ? schema : []).flatMap((property): DatabaseProperty[] => {
    if (typeof property !== 'object' || property === null) return [];
    const { id, name, type } = property as Record<string, unknown>;

    return type === 'date' && typeof id === 'string' ? [{ id, name: typeof name === 'string' && name !== '' ? name : 'Date', type }] : [];
  });

/** One line on the state of a link, for the dialog. */
export const statusLine = (state: LinkState, running: boolean, format: (at: number) => string): string => {
  if (running) return shellText('Synchronisation en cours…');
  if (state.lastSync === undefined) return shellText('Pas encore synchronisée.');

  return state.lastError === undefined
    ? shellText('Dernière synchro : {v0}', { v0: format(state.lastSync) })
    : shellText('Dernière tentative : {v0}. Erreur : {v1}', { v0: format(state.lastSync), v1: state.lastError });
};

const NEW_CALENDAR = '__new__';

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attributes: Record<string, string> = {}): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);

  if (text !== undefined) node.textContent = text;
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
  return node;
};

const button = (label: string, testId: string, onClick: () => void, primary = false): HTMLButtonElement => {
  const node = element('button', label, { type: 'button', 'data-blok-testid': testId, ...(primary ? { 'data-primary': '' } : {}) });

  node.addEventListener('click', onClick);
  return node;
};

const when = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export interface SyncDialogInput {
  sync: AppleCalendarSync;
  events: AppleEventStore;
  databaseId: string;
  pageId: string;
  /** The database's schema, read when the dialog opens. */
  readSchema(): Promise<unknown>;
}

/** "Synchroniser avec Apple Calendrier…": link a database, or show its state and stop it. */
export const openAppleCalendarDialog = (input: SyncDialogInput): void => {
  const overlay = element('div', undefined, { 'data-desktop-settings-overlay': '', 'data-apple-calendar-dialog': '' });
  const surface = element('section', undefined, { 'data-apple-calendar-surface': '' });
  const title = element('h2', shellText('Synchroniser avec Apple Calendrier'), { id: 'apple-calendar-title' });
  const body = element('div');
  const close = button('×', 'apple-calendar-close', () => dialog.close());

  close.setAttribute('aria-label', shellText('Fermer'));
  surface.append(element('header'), body);
  surface.firstElementChild?.append(title, close);
  overlay.append(surface);
  let busy = false;

  const fail = (error: unknown): void => {
    const note = element('p', error instanceof Error ? error.message : String(error), { 'data-error': '', role: 'alert' });

    body.querySelector('[data-error]')?.remove();
    body.append(note);
  };

  const renderLinked = (link: { config: LinkConfig; state: LinkState }): void => {
    const running = input.sync.isRunning(input.databaseId);
    const journal = element('ol', undefined, { 'data-apple-calendar-journal': '' });

    link.state.journal.slice(-10).reverse().forEach((entry) => {
      const item = element('li');

      item.append(element('time', when(entry.at)), element('span', entry.message));
      journal.append(item);
    });
    body.replaceChildren(
      element('p', shellText('Cette base est synchronisée avec le calendrier « {v0} ».', { v0: link.config.calendarTitle })),
      element('p', statusLine(link.state, running, when), { 'data-status': '', ...(link.state.lastError === undefined ? {} : { 'data-failed': '' }) }),
      ...(link.state.journal.length === 0 ? [] : [element('h3', shellText('Journal')), journal]),
      element('footer'),
    );
    body.lastElementChild?.append(
      button(shellText('Arrêter la synchro'), 'apple-calendar-stop', () => {
        void input.sync.disconnect(input.databaseId).then(render, fail);
      }),
      button(shellText('Synchroniser maintenant'), 'apple-calendar-sync-now', () => {
        void input.sync.syncNow(input.databaseId).catch(fail);
      }, true),
    );
  };

  const renderSetup = async (): Promise<void> => {
    body.replaceChildren(element('p', shellText('Lecture des calendriers…')));
    const access = await input.events.access();

    if (access === 'notDetermined') {
      body.replaceChildren(
        element('p', shellText('Blok a besoin de votre accord pour lire et écrire dans Calendrier. macOS va vous le demander.')),
        element('footer'),
      );
      body.lastElementChild?.append(button(shellText('Autoriser l’accès à Calendrier'), 'apple-calendar-allow', () => {
        void input.events.requestAccess().then(render, fail);
      }, true));
      return;
    }
    if (access !== 'authorized') {
      body.replaceChildren(element('p', access === 'unavailable'
        ? shellText('Apple Calendrier n’est disponible que dans l’app Blok pour Mac.')
        : shellText('Blok n’a pas accès à Calendrier. Ouvrez Réglages Système › Confidentialité et sécurité › Calendriers, puis donnez l’accès complet à Blok.')));
      return;
    }
    const [calendars, schema] = await Promise.all([input.events.calendars(), input.readSchema()]);
    const writable = calendars.filter(calendar => calendar.writable);
    const dates = dateProperties(schema);

    if (dates.length === 0) {
      body.replaceChildren(element('p', shellText('Ajoutez d’abord une propriété Date à cette base : chaque ligne datée devient un événement.')));
      return;
    }
    const calendarField = element('select', undefined, { 'data-blok-testid': 'apple-calendar-calendar', id: 'apple-calendar-calendar' });
    const dateField = element('select', undefined, { 'data-blok-testid': 'apple-calendar-date', id: 'apple-calendar-date' });

    calendarField.append(element('option', shellText('Nouveau calendrier « Blok »'), { value: NEW_CALENDAR }));
    writable.forEach(calendar => calendarField.append(element('option', `${calendar.title} — ${calendar.source}`, { value: calendar.id })));
    dates.forEach(property => dateField.append(element('option', property.name, { value: property.id })));
    body.replaceChildren(
      element('p', shellText('Chaque ligne datée devient un événement, et chaque événement du calendrier une ligne. Une modification d’un côté passe de l’autre ; si les deux ont changé, la plus récente gagne.')),
      element('label', shellText('Calendrier'), { for: 'apple-calendar-calendar' }), calendarField,
      element('label', shellText('Date de l’événement'), { for: 'apple-calendar-date' }), dateField,
      element('footer'),
    );
    body.lastElementChild?.append(button(shellText('Synchroniser'), 'apple-calendar-start', () => {
      if (busy) return;
      busy = true;
      void (async () => {
        const chosen: AppleCalendarInfo = calendarField.value === NEW_CALENDAR
          ? await input.events.createCalendar('Blok')
          : writable.find(calendar => calendar.id === calendarField.value) ?? writable[0];

        await input.sync.connect({ databaseId: input.databaseId, pageId: input.pageId, datePropertyId: dateField.value, calendarId: chosen.id, calendarTitle: chosen.title });
      })().then(render, fail).finally(() => { busy = false; });
    }, true));
  };

  function render(): void {
    const link = input.sync.link(input.databaseId);

    if (link !== undefined) renderLinked(link);
    else void renderSetup().catch(fail);
  }

  const stop = input.sync.subscribe(() => {
    if (input.sync.link(input.databaseId) !== undefined) render();
  });
  const dialog = openModalDialog({
    content: overlay, surface, labelledBy: 'apple-calendar-title',
    initialFocus: () => surface.querySelector('[data-primary]') ?? close,
    onDismiss: () => dialog.close(),
    onClose: stop,
  });

  render();
};
