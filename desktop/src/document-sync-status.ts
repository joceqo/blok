import {shellText} from './shell-i18n';
import type { CollaborationStatusChangedPayload } from '@bloklabs/core/full';

type DocumentStatus = Pick<CollaborationStatusChangedPayload, 'status' | 'error' | 'save'>;

interface SyncNotice {
  state: 'connecting' | 'connected' | 'pending' | 'offline' | 'unconfirmed' | 'denied' | 'error';
  message: string;
}

export function documentSyncStatus(event: DocumentStatus | undefined, metadataPending: boolean): SyncNotice {
  const save = event?.save;
  if (save?.state === 'blocked' || save?.state === 'quarantined') {
    // The cause, spelled out. A user reporting this cannot open the inspector,
    // and the quarantine that produced it lives in memory: once the page is
    // gone, so is every trace of why it refused.
    const cause = [save.state, save.reason, `${save.quarantinedOperations}`].filter(Boolean).join(' · ');
    return { state: 'error', message: `${shellText("Certaines modifications n’ont pas été enregistrées. Copiez-les avant de quitter cette page.")} (${cause})` };
  }
  if (event?.status === 'error') {
    if (event.error === 'unauthorized' || event.error === 'forbidden') {
      return { state: 'denied', message: shellText("La session n’a plus accès à cette page. Vérifiez votre connexion au compte et vos droits.") };
    }
    return { state: 'error', message: shellText("Synchronisation interrompue. Copiez vos dernières modifications avant de rouvrir la page.") };
  }
  const pending = metadataPending || save?.state === 'pending';
  if (event?.status === 'offline') {
    return { state: 'offline', message: pending
      ? shellText("Hors connexion · Modifications en attente. Gardez cette page ouverte.")
      : shellText("Hors connexion · Reconnexion automatique…") };
  }
  if (pending) return { state: 'pending', message: shellText("Modifications en attente d’enregistrement…") };
  if (event?.status !== 'connected') return { state: 'connecting', message: shellText("Connexion au serveur…") };
  if (save?.state !== 'saved') {
    return { state: 'unconfirmed', message: shellText("Connexion établie · Enregistrement non confirmé.") };
  }
  return { state: 'connected', message: '' };
}
