import { shellText } from '../shell-i18n';

/** At most this many events in the sidebar; the calendar holds the rest. */
export const UPCOMING_CAP = 3;

/**
 * What the sidebar shows, and how much it is holding back.
 *
 * Ten events pushed the page tree below the fold. Three answers "what is
 * next", and the count invites the reader to the calendar for the rest.
 */
export function splitUpcoming<T>(events: readonly T[], limit: number | undefined): { shown: T[]; hidden: number } {
  // The cap is a ceiling, not a quota: a user who asked for fewer gets fewer.
  const room = Math.min(UPCOMING_CAP, limit ?? UPCOMING_CAP);
  return { shown: events.slice(0, room), hidden: Math.max(0, events.length - room) };
}

/**
 * What the single button under the list says.
 *
 * There used to be two — "Voir le calendrier" and "Voir N autres" — with the
 * same icon and the same action. One button, whose wording follows what is
 * held back, says the same thing without the duplication.
 */
export function upcomingActionLabel(hidden: number): string {
  if (hidden <= 0) return shellText('Voir le calendrier');
  return hidden === 1
    ? shellText('Voir {count} autre', { count: String(hidden) })
    : shellText('Voir {count} autres', { count: String(hidden) });
}
