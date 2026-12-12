import { eventPrint, rowPrint } from './mapping';
import { planSync, type JournalEntry as PlanEntry, type Pair, type SyncAction } from './reconcile';
import type { AppleEvent, AppleEventStore, DatabaseRowStore, SyncRow } from './types';

/** One database linked to one Apple calendar, on this Mac. */
export interface LinkConfig {
  databaseId: string;
  /** The document that holds the database block. */
  pageId: string;
  datePropertyId: string;
  calendarId: string;
  calendarTitle: string;
}

export type JournalEntry = PlanEntry | { at: number; kind: 'error'; rowId?: string; message: string };

export interface LinkState {
  pairs: Pair[];
  lastSync?: number;
  lastError?: string;
  /** The last entries, oldest first. Shown in the sync dialog. */
  journal: JournalEntry[];
}

export const JOURNAL_LIMIT = 50;

export const emptyLinkState = (): LinkState => ({ pairs: [], journal: [] });

export interface SyncRun {
  config: LinkConfig;
  state: LinkState;
  events: AppleEventStore;
  rows: DatabaseRowStore;
  now: number;
  /** Where to look for events made in Apple Calendar (days). Paired events are found wherever they are. */
  window: { from: string; to: string };
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * One full pass: read both sides, plan, apply. A failed write is journaled
 * and its pair kept as it was, so the next pass tries again.
 */
export const runSync = async (run: SyncRun): Promise<LinkState> => {
  const { config, events, rows } = run;
  const allRows = await rows.rows();
  const inWindow = await events.events(config.calendarId, run.window.from, run.window.to);
  const known = [...new Set([...run.state.pairs.map(pair => pair.externalId), ...allRows.flatMap(row => (row.externalId === undefined ? [] : [row.externalId]))])];
  const found = known.length === 0 ? [] : await events.find(config.calendarId, known);
  const seen = new Set<string>();
  const merged: AppleEvent[] = [];

  for (const event of [...found, ...inWindow]) {
    // A recurring event comes once per occurrence, all with one id: the planner skips those.
    if (!event.recurring && seen.has(event.id)) continue;
    seen.add(event.id);
    merged.push(event);
  }
  const plan = planSync({ pageId: config.pageId, pairs: run.state.pairs, rows: allRows, events: merged, now: run.now });
  const byRow = new Map<string, SyncRow>(allRows.map(row => [row.id, row]));
  const oldPair = (rowId?: string, eventId?: string): Pair | undefined =>
    run.state.pairs.find(pair => (rowId !== undefined && pair.rowId === rowId) || (eventId !== undefined && pair.eventId === eventId));
  const pairs: Pair[] = [];
  const journal: JournalEntry[] = [...run.state.journal, ...plan.journal];
  let lastError: string | undefined;

  const apply = async (action: SyncAction): Promise<void> => {
    switch (action.kind) {
      case 'keep':
        pairs.push(action.pair);
        return;
      case 'createEvent':
      case 'updateEvent': {
        const row = byRow.get(action.rowId);
        const saved = await events.save(config.calendarId, action.fields, action.kind === 'updateEvent' ? action.eventId : undefined);

        if (row?.externalId !== saved.externalId) await rows.setExternalId(action.rowId, saved.externalId);
        pairs.push({ rowId: action.rowId, eventId: saved.id, externalId: saved.externalId, rowPrint: rowPrint({ title: row?.title ?? action.fields.title, date: row?.date ?? null }), eventPrint: eventPrint(saved) });
        return;
      }
      case 'deleteEvent':
        await events.remove(action.eventId);
        if (action.rowId !== undefined) await rows.setExternalId(action.rowId, null);
        return;
      case 'createRow': {
        const rowId = await rows.createRow(action.values, action.event.externalId);

        pairs.push({ rowId, eventId: action.event.id, externalId: action.event.externalId, rowPrint: rowPrint(action.values), eventPrint: eventPrint(action.event) });
        return;
      }
      case 'updateRow':
        await rows.updateRow(action.rowId, action.values);
        if (byRow.get(action.rowId)?.externalId !== action.event.externalId) await rows.setExternalId(action.rowId, action.event.externalId);
        pairs.push({ rowId: action.rowId, eventId: action.event.id, externalId: action.event.externalId, rowPrint: rowPrint(action.values), eventPrint: eventPrint(action.event) });
        return;
      case 'deleteRow':
        await rows.deleteRow(action.rowId);
        return;
    }
  };

  for (const action of plan.actions) {
    try {
      await apply(action);
    } catch (error) {
      const rowId = 'rowId' in action ? action.rowId : undefined;
      const eventId = action.kind === 'updateEvent' || action.kind === 'deleteEvent' ? action.eventId : action.kind === 'updateRow' || action.kind === 'createRow' ? action.event.id : undefined;
      const kept = oldPair(rowId, eventId);

      if (kept !== undefined) pairs.push(kept);
      lastError = message(error);
      journal.push({ at: run.now, kind: 'error', ...(rowId === undefined ? {} : { rowId }), message: `La synchro n'a pas pu écrire : ${lastError}` });
    }
  }

  return {
    pairs,
    lastSync: run.now,
    ...(lastError === undefined ? {} : { lastError }),
    journal: journal.slice(-JOURNAL_LIMIT),
  };
};
