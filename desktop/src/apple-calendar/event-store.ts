import type { AppleCalendarAccess, AppleCalendarInfo, AppleEvent, AppleEventStore, EventFields } from './types';

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

const tauriInvoke = (): Invoke | undefined =>
  (window as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__?.invoke;

/** True in the Mac app, where EventKit is reachable. */
export const appleCalendarAvailable = (): boolean => tauriInvoke() !== undefined && /Mac/.test(navigator.platform);

/** EventKit through the `apple_calendar` command (desktop/src-tauri/src/macos_calendar.m). */
export const tauriEventStore = (invoke: Invoke | undefined = tauriInvoke()): AppleEventStore => {
  const call = <T>(request: Record<string, unknown>): Promise<T> => {
    if (invoke === undefined) return Promise.reject(new Error('Apple Calendrier demande l’app Blok pour Mac.'));

    return invoke('apple_calendar', { request }) as Promise<T>;
  };

  return {
    access: () => call<AppleCalendarAccess>({ op: 'access' }).catch(() => 'unavailable' as const),
    requestAccess: () => call<boolean>({ op: 'requestAccess' }),
    calendars: () => call<AppleCalendarInfo[]>({ op: 'calendars' }),
    createCalendar: title => call<AppleCalendarInfo>({ op: 'createCalendar', title }),
    events: (calendarId, from, to) => call<AppleEvent[]>({ op: 'events', calendarId, from, to }),
    find: (calendarId, externalIds) => call<AppleEvent[]>({ op: 'find', calendarId, externalIds }),
    save: (calendarId: string, fields: EventFields, id?: string) => call<AppleEvent>({ op: 'save', calendarId, fields, ...(id === undefined ? {} : { id }) }),
    remove: id => call<void>({ op: 'remove', id }).then(() => undefined),
  };
};

/** Runs `listener` on each EventKit change notification. Returns the stop. */
export const onAppleCalendarChanged = async (listener: () => void): Promise<() => void> => {
  if (tauriInvoke() === undefined) return () => undefined;
  const { listen } = await import('@tauri-apps/api/event');

  return listen('apple-calendar-changed', () => listener());
};
