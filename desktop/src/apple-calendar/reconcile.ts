import { dateToEventTimes, eventPrint, eventToRowValues, rowIdFromLink, rowLink, rowPrint } from './mapping';
import type { AppleEvent, EventFields, RowValues, SyncRow } from './types';

/** A row and its event as they were at the last sync. */
export interface Pair {
  rowId: string;
  eventId: string;
  externalId: string;
  rowPrint: string;
  eventPrint: string;
}

export type SyncAction =
  | { kind: 'keep'; pair: Pair }
  | { kind: 'createEvent'; rowId: string; fields: EventFields }
  | { kind: 'updateEvent'; rowId: string; eventId: string; fields: EventFields }
  | { kind: 'deleteEvent'; eventId: string; rowId?: string }
  | { kind: 'createRow'; event: AppleEvent; values: RowValues }
  | { kind: 'updateRow'; rowId: string; event: AppleEvent; values: RowValues }
  | { kind: 'deleteRow'; rowId: string };

export interface JournalEntry {
  at: number;
  kind: 'conflict' | 'skipped';
  rowId?: string;
  /** Which side's version was kept. */
  winner?: 'blok' | 'apple';
  message: string;
}

export interface SyncInput {
  /** The database's page: event links name it. */
  pageId: string;
  pairs: Pair[];
  /** Every row of the database (templates left out). */
  rows: SyncRow[];
  /**
   * The calendar's events in the sync window, plus every paired event found
   * by external id wherever it falls. A paired event missing here was deleted.
   */
  events: AppleEvent[];
  now: number;
}

const values = (row: SyncRow): RowValues => ({ title: row.title, date: row.date });
const quoted = (title: string): string => `« ${title.trim() || 'Sans titre'} »`;

/**
 * What one sync does, decided without touching either side. Each side's
 * change since the last sync is its print against the pair's; when both
 * changed, the later edit wins and the journal says so.
 */
export const planSync = (input: SyncInput): { actions: SyncAction[]; journal: JournalEntry[] } => {
  const actions: SyncAction[] = [];
  const journal: JournalEntry[] = [];
  const rows = new Map(input.rows.map(row => [row.id, row]));
  const byId = new Map<string, AppleEvent>();
  const byExternal = new Map<string, AppleEvent>();
  const skipped = new Set<string>();
  const recurring = new Set<string>();

  for (const event of input.events) {
    if (event.recurring) {
      recurring.add(event.id);
      recurring.add(event.externalId);
      if (!skipped.has(event.id)) {
        skipped.add(event.id);
        journal.push({ at: input.now, kind: 'skipped', message: `${quoted(event.title)} se répète : la synchro des événements récurrents n'est pas encore branchée, il reste seulement dans Apple Calendrier.` });
      }
      continue;
    }
    byId.set(event.id, event);
    byExternal.set(event.externalId, event);
  }
  const usedRows = new Set<string>();
  const usedEvents = new Set<string>();
  const fieldsFor = (row: SyncRow): EventFields | null => {
    const times = dateToEventTimes(row.date);

    return times === null ? null : { title: row.title, ...times, url: rowLink(input.pageId, row.id) };
  };
  const pairOf = (row: SyncRow, event: AppleEvent): Pair => ({
    rowId: row.id, eventId: event.id, externalId: event.externalId, rowPrint: rowPrint(values(row)), eventPrint: eventPrint(event),
  });

  /** A row and an event known to belong together; `last` is their pair at the last sync, if any. */
  const settle = (row: SyncRow, event: AppleEvent, last: Pair | undefined): void => {
    usedRows.add(row.id);
    usedEvents.add(event.id);
    const nowRow = rowPrint(values(row));
    const nowEvent = eventPrint(event);

    if (nowRow === nowEvent) {
      actions.push({ kind: 'keep', pair: pairOf(row, event) });
      return;
    }
    const rowChanged = last === undefined || nowRow !== last.rowPrint;
    const eventChanged = last === undefined || nowEvent !== last.eventPrint;
    const blokWins = rowChanged && (!eventChanged || row.editedAt >= event.lastModified);

    if (rowChanged && eventChanged) {
      journal.push({
        at: input.now, kind: 'conflict', rowId: row.id, winner: blokWins ? 'blok' : 'apple',
        message: blokWins
          ? `${quoted(row.title)} a changé des deux côtés : la version de Blok, plus récente, remplace celle d'Apple Calendrier.`
          : `${quoted(event.title)} a changé des deux côtés : la version d'Apple Calendrier, plus récente, remplace celle de Blok.`,
      });
    }
    if (blokWins) {
      const fields = fieldsFor(row);

      actions.push(fields === null ? { kind: 'deleteEvent', eventId: event.id, rowId: row.id } : { kind: 'updateEvent', rowId: row.id, eventId: event.id, fields });
      return;
    }
    actions.push({ kind: 'updateRow', rowId: row.id, event, values: eventToRowValues(event, row.date) });
  };

  for (const pair of input.pairs) {
    const row = rows.get(pair.rowId);

    // Its event became a series on the phone: both stay as they are until recurrence is wired.
    if (recurring.has(pair.eventId) || recurring.has(pair.externalId)) {
      if (row !== undefined) usedRows.add(row.id);
      actions.push({ kind: 'keep', pair });
      continue;
    }
    const event = byId.get(pair.eventId) ?? byExternal.get(pair.externalId);

    if (event !== undefined && usedEvents.has(event.id)) continue;
    if (row !== undefined && event !== undefined) {
      settle(row, event, pair);
      continue;
    }
    if (row === undefined && event !== undefined) {
      usedEvents.add(event.id);
      actions.push({ kind: 'deleteEvent', eventId: event.id });
      continue;
    }
    if (row === undefined) continue;
    usedRows.add(row.id);
    // The event is gone. An untouched row goes with it; an edited one keeps its event.
    if (rowPrint(values(row)) === pair.rowPrint) {
      actions.push({ kind: 'deleteRow', rowId: row.id });
      continue;
    }
    const fields = fieldsFor(row);

    if (fields !== null) {
      journal.push({ at: input.now, kind: 'conflict', rowId: row.id, winner: 'blok', message: `${quoted(row.title)} a été supprimé d'Apple Calendrier mais modifié dans Blok depuis : la ligne reste et l'événement est recréé.` });
      actions.push({ kind: 'createEvent', rowId: row.id, fields });
    }
  }

  // Rows the state does not know: a row that names its event is relinked, never duplicated.
  for (const row of input.rows) {
    if (usedRows.has(row.id) || (row.externalId !== undefined && recurring.has(row.externalId))) continue;
    const named = row.externalId === undefined ? undefined : byExternal.get(row.externalId);
    const linked = named ?? [...byId.values()].find(event => !usedEvents.has(event.id) && rowIdFromLink(event.url, input.pageId) === row.id);

    if (linked !== undefined && !usedEvents.has(linked.id)) {
      settle(row, linked, undefined);
      continue;
    }
    const fields = fieldsFor(row);

    if (fields !== null) {
      usedRows.add(row.id);
      actions.push({ kind: 'createEvent', rowId: row.id, fields });
    }
  }

  for (const event of byId.values()) {
    if (usedEvents.has(event.id)) continue;
    usedEvents.add(event.id);
    // Blok made it for a row that is no longer there.
    if (rowIdFromLink(event.url, input.pageId) !== undefined) {
      actions.push({ kind: 'deleteEvent', eventId: event.id });
      continue;
    }
    actions.push({ kind: 'createRow', event, values: eventToRowValues(event) });
  }

  return { actions, journal };
};
