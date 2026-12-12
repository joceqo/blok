/**
 * The shapes the Apple Calendar sync trades in. Times cross the native bridge
 * as local wall time: `YYYY-MM-DD` for an all-day event (end day inclusive),
 * `YYYY-MM-DDTHH:mm` otherwise, as Blok's date property stores them.
 */

/** Times and title of an event, the part both sides compare. */
export interface EventTimes {
  start: string;
  end: string;
  allDay: boolean;
}

export interface EventFields extends EventTimes {
  title: string;
  /** Deep link back to the row (EKEvent.URL). */
  url?: string;
  notes?: string;
}

/** An EKEvent as the bridge reports it. */
export interface AppleEvent extends EventFields {
  /** EKEvent.eventIdentifier: this Mac's handle. */
  id: string;
  /** calendarItemExternalIdentifier: the same on every device iCloud reaches. */
  externalId: string;
  calendarId: string;
  /** EKEvent.lastModifiedDate, in ms. */
  lastModified: number;
  /** Has recurrence rules. Simple events only for now: these are left alone. */
  recurring: boolean;
}

export interface AppleCalendarInfo {
  id: string;
  title: string;
  /** `#rrggbb`. */
  color?: string;
  writable: boolean;
  /** The account it lives in: iCloud, On My Mac… */
  source: string;
}

export type AppleCalendarAccess = 'authorized' | 'denied' | 'notDetermined' | 'restricted' | 'writeOnly' | 'unavailable';

/** EventKit behind an interface, so the sync is tested without it. */
export interface AppleEventStore {
  access(): Promise<AppleCalendarAccess>;
  /** Asks macOS for full access. True once granted. */
  requestAccess(): Promise<boolean>;
  calendars(): Promise<AppleCalendarInfo[]>;
  /** A new calendar in the default account (iCloud when there is one). */
  createCalendar(title: string): Promise<AppleCalendarInfo>;
  /** Events of one calendar overlapping [from, to] (days, `YYYY-MM-DD`). */
  events(calendarId: string, from: string, to: string): Promise<AppleEvent[]>;
  /** Events of one calendar by external id; a missing one is absent from the answer. */
  find(calendarId: string, externalIds: string[]): Promise<AppleEvent[]>;
  /** Creates (no id) or updates an event, and gives it back as saved. */
  save(calendarId: string, fields: EventFields, id?: string): Promise<AppleEvent>;
  remove(id: string): Promise<void>;
}

/** A database row as the sync sees it. */
export interface SyncRow {
  id: string;
  title: string;
  /** The date property's stored value, or null. */
  date: string | null;
  /** Last local edit, in ms. */
  editedAt: number;
  /** The external id written on the row, when it has one for this calendar. */
  externalId?: string;
}

export interface RowValues {
  title: string;
  date: string | null;
}

/** The database side, behind an interface for the same reason. */
export interface DatabaseRowStore {
  rows(): Promise<SyncRow[]>;
  /** Creates a row; gives its id. */
  createRow(values: RowValues, externalId: string): Promise<string>;
  updateRow(rowId: string, values: RowValues): Promise<void>;
  deleteRow(rowId: string): Promise<void>;
  /** Writes (or clears, with null) the event's external id on the row. */
  setExternalId(rowId: string, externalId: string | null): Promise<void>;
  close(): Promise<void>;
}
