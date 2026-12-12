import { readFile, writeFile } from '../storage';
import { shellText } from '../shell-i18n';
import type { WorkspaceRef } from '../workspace-registry';
import { AppleCalendarSync, type StoredLink } from './controller';
import { appleCalendarAvailable, onAppleCalendarChanged, tauriEventStore } from './event-store';

const FILE = 'apple-calendar-sync-v1';
/** Besides EventKit's notifications and local edits, a pass every few minutes. */
const PERIOD_MS = 5 * 60_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseLinks = (raw: string | null): StoredLink[] => {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);

    return Array.isArray(value) ? value.filter((link): link is StoredLink => isRecord(link) && isRecord(link.config) && isRecord(link.state)
      && typeof link.config.databaseId === 'string' && Array.isArray(link.state.pairs) && Array.isArray(link.state.journal)) : [];
  } catch {
    return [];
  }
};

/** A database's schema in a page as the export route serves it (blocks flat or nested). */
export const schemaFromPageJson = (raw: string, databaseId: string): unknown => {
  const seen = new Set<unknown>();
  const visit = (value: unknown): unknown => {
    if ((!isRecord(value) && !Array.isArray(value)) || seen.has(value)) return undefined;
    seen.add(value);
    if (isRecord(value) && value.id === databaseId && value.type === 'database' && isRecord(value.data)) return value.data.schema;
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
      const found = visit(child);

      if (found !== undefined) return found;
    }
    return undefined;
  };

  try {
    return visit(JSON.parse(raw));
  } catch {
    return undefined;
  }
};

export interface AppleCalendarHost {
  sync: AppleCalendarSync;
  /** The `calendar` lever for a database editor on this page. */
  databaseLever(pageId: string, readSchema: (databaseId: string) => Promise<unknown>): { label: string; manage(context: { databaseId: string }): void };
  /** A local edit on a page: syncs it soon if one of its databases is linked. */
  edited(pageId: string): void;
  stop(): void;
}

/**
 * Apple Calendar sync for one workspace, in the Mac app. Links live on this
 * Mac (EventKit is per device), in a workspace file; the identity of each
 * event rides on its row, so a second Mac relinks instead of duplicating.
 */
export const startAppleCalendar = (ref: WorkspaceRef, repository: { ticket(doc: string): Promise<string> }): AppleCalendarHost | undefined => {
  if (ref.kind !== 'remote' || !appleCalendarAvailable()) return undefined;
  const events = tauriEventStore();
  const sync = new AppleCalendarSync({
    persistence: {
      load: async () => parseLinks(await readFile(FILE, ref)),
      save: links => writeFile(FILE, JSON.stringify(links), ref),
    },
    events,
    openRows: async (config) => (await import('./row-store')).openRowStore({
      server: `${ref.server}/api/blok`,
      pageId: config.pageId,
      databaseId: config.databaseId,
      datePropertyId: config.datePropertyId,
      calendarId: config.calendarId,
      ticket: doc => repository.ticket(doc),
      actor: { id: ref.accountId, name: 'Apple Calendrier' },
    }),
  });
  const timer = setInterval(() => { void sync.syncAll(); }, PERIOD_MS);
  let unlisten: () => void = () => undefined;
  let stopped = false;

  void sync.start().then(() => sync.syncAll()).catch(() => undefined);
  void onAppleCalendarChanged(() => sync.changed()).then((stop) => {
    if (stopped) stop();
    else unlisten = stop;
  });

  return {
    sync,
    databaseLever: (pageId, readSchema) => ({
      label: shellText('Synchroniser avec Apple Calendrier…'),
      manage: ({ databaseId }) => {
        void import('./dialog').then(({ openAppleCalendarDialog }) => openAppleCalendarDialog({
          sync, events, databaseId, pageId, readSchema: () => readSchema(databaseId),
        }));
      },
    }),
    edited: (pageId) => {
      if (sync.links().some(link => link.config.pageId === pageId)) sync.changed();
    },
    stop: () => {
      stopped = true;
      clearInterval(timer);
      unlisten();
      sync.stop();
    },
  };
};
