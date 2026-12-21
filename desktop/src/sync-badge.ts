/**
 * What the top bar says about synchronisation.
 *
 * This replaces a sentence pinned to the bottom-right of the page, which was
 * always there and therefore never read. A badge appears only when something
 * is off, and the detail — how many edits are waiting — is behind a hover.
 */
import { shellText } from './shell-i18n';

export type SyncState =
  | 'connecting' | 'connected' | 'pending' | 'offline' | 'unconfirmed' | 'denied' | 'error';

export interface SyncBadge {
  label: string;
  hint: string;
  /** How loud the badge should look. */
  tone: 'quiet' | 'warn' | 'alert';
}

/** What edits are waiting, said the way a reader expects. */
function waiting(pending: number): string {
  return pending > 1
    ? shellText('{count} modifications seront synchronisées la prochaine fois que vous serez en ligne.', { count: String(pending) })
    : shellText('{count} modification sera synchronisée la prochaine fois que vous serez en ligne.', { count: String(pending) });
}

/**
 * The badge for a state, or nothing when the document is in sync.
 *
 * `denied` and `error` stay apart on purpose: one means the session lost its
 * rights, the other that syncing broke. They call for opposite reactions, and
 * merging them is what the third-party panel had to do.
 */
export function syncBadge(state: SyncState, pending: number): SyncBadge | undefined {
  switch (state) {
    case 'connected':
      // Saying "all good" permanently is noise; silence is the signal.
      return undefined;
    case 'offline':
      return { label: shellText('Hors-ligne'), hint: waiting(pending), tone: 'warn' };
    case 'denied':
      return {
        label: shellText('Accès refusé'),
        hint: shellText('La session n’a plus accès à cette page. Vérifiez votre connexion au compte et vos droits.'),
        tone: 'alert',
      };
    case 'error':
      return {
        label: shellText('Erreur'),
        hint: shellText('Synchronisation interrompue. Copiez vos dernières modifications avant de rouvrir la page.'),
        tone: 'alert',
      };
    case 'connecting':
      return { label: shellText('Connexion…'), hint: shellText('Connexion au serveur…'), tone: 'quiet' };
    default:
      // `pending` and `unconfirmed` both mean "connected, not yet durable".
      return { label: shellText('Enregistrement…'), hint: waiting(pending), tone: 'quiet' };
  }
}
