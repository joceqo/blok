import { emptyLinkState, JOURNAL_LIMIT, runSync, type LinkConfig, type LinkState } from './engine';
import type { AppleEventStore, DatabaseRowStore } from './types';

export interface StoredLink {
  config: LinkConfig;
  state: LinkState;
}

export interface LinkPersistence {
  load(): Promise<StoredLink[]>;
  save(links: StoredLink[]): Promise<void>;
}

/** After a burst of EventKit notifications, one pass. */
const CHANGE_DELAY_MS = 2000;

const day = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Where events made in Apple Calendar are looked for: a year back, two ahead (EventKit caps a query at four). */
export const syncWindow = (now: number): { from: string; to: string } => {
  const from = new Date(now);
  const to = new Date(now);

  from.setFullYear(from.getFullYear() - 1);
  to.setFullYear(to.getFullYear() + 2);
  to.setDate(to.getDate() - 1);

  return { from: day(from), to: day(to) };
};

/**
 * Every database this Mac syncs with Apple Calendar. A pass opens the
 * database's page, runs the engine and closes it; passes of one link never
 * overlap, and requests made during a pass give exactly one more.
 */
export class AppleCalendarSync {
  private readonly stored = new Map<string, StoredLink>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly again = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private changeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: {
    persistence: LinkPersistence;
    events: AppleEventStore;
    openRows(config: LinkConfig): Promise<DatabaseRowStore>;
    now?: () => number;
  }) {}

  async start(): Promise<void> {
    await this.restore(await this.deps.persistence.load());
  }

  async restore(links: StoredLink[]): Promise<void> {
    this.stored.clear();
    links.forEach(link => this.stored.set(link.config.databaseId, link));
    this.notify();
  }

  links(): StoredLink[] {
    return [...this.stored.values()];
  }

  link(databaseId: string): StoredLink | undefined {
    return this.stored.get(databaseId);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Links (or relinks) a database, then syncs it. A new calendar starts from an empty state. */
  async connect(config: LinkConfig): Promise<void> {
    const previous = this.stored.get(config.databaseId);
    const state = previous !== undefined && previous.config.calendarId === config.calendarId && previous.config.datePropertyId === config.datePropertyId
      ? previous.state
      : emptyLinkState();

    this.stored.set(config.databaseId, { config, state });
    await this.persist();
    await this.syncNow(config.databaseId);
  }

  /** Stops syncing. Rows and events stay where they are. */
  async disconnect(databaseId: string): Promise<void> {
    this.stored.delete(databaseId);
    await this.persist();
  }

  isRunning(databaseId: string): boolean {
    return this.running.has(databaseId);
  }

  syncNow(databaseId: string): Promise<void> {
    const running = this.running.get(databaseId);

    if (running === undefined) return this.pass(databaseId);
    const queued = this.again.get(databaseId) ?? running.then(() => {
      this.again.delete(databaseId);
      return this.pass(databaseId);
    });

    this.again.set(databaseId, queued);
    return queued;
  }

  syncAll(): Promise<void> {
    return Promise.all(this.links().map(link => this.syncNow(link.config.databaseId))).then(() => undefined);
  }

  /** EventKit's change notification, or a local edit: one pass for every link, after the burst. */
  changed(): void {
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => { void this.syncAll(); }, CHANGE_DELAY_MS);
  }

  stop(): void {
    clearTimeout(this.changeTimer);
    this.listeners.clear();
  }

  private pass(databaseId: string): Promise<void> {
    const work = this.run(databaseId).finally(() => {
      this.running.delete(databaseId);
      this.notify();
    });

    this.running.set(databaseId, work);
    this.notify();
    return work;
  }

  private async run(databaseId: string): Promise<void> {
    const link = this.stored.get(databaseId);

    if (link === undefined) return;
    const now = this.deps.now?.() ?? Date.now();
    let next: LinkState;

    try {
      if (await this.deps.events.access() !== 'authorized') throw new Error('Blok n’a pas accès à Calendrier. Autorisez-le dans Réglages Système › Confidentialité et sécurité › Calendriers.');
      const rows = await this.deps.openRows(link.config);

      try {
        next = await runSync({ config: link.config, state: link.state, events: this.deps.events, rows, now, window: syncWindow(now) });
      } finally {
        await rows.close();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      next = { ...link.state, lastError: message, journal: [...link.state.journal, { at: now, kind: 'error' as const, message }].slice(-JOURNAL_LIMIT) };
    }
    // Stopped during the pass: nothing to keep.
    if (this.stored.get(databaseId) !== link) return;
    this.stored.set(databaseId, { config: link.config, state: next });
    await this.persist();
  }

  private async persist(): Promise<void> {
    await this.deps.persistence.save(this.links());
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach(listener => listener());
  }
}
