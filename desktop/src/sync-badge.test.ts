import { describe, expect, it } from 'vitest';

import { syncBadge } from './sync-badge';

/**
 * The badge replaces a sentence pinned to the bottom of the page. It must stay
 * silent when everything is fine, and say what is at stake when it is not —
 * the number of edits waiting is the only thing a user can act on.
 */
describe('badge de synchronisation', () => {
  it('ne montre rien quand tout est synchronisé', () => {
    // A permanent indicator saying "fine" is noise; the absence is the signal.
    expect(syncBadge('connected', 0)).toBeUndefined();
  });

  it('annonce « Hors-ligne » et ce qui attend', () => {
    const badge = syncBadge('offline', 0);

    expect(badge?.label).toBe('Hors-ligne');
    expect(badge?.hint).toBe('0 modification sera synchronisée la prochaine fois que vous serez en ligne.');
  });

  it('accorde le pluriel', () => {
    expect(syncBadge('offline', 1)?.hint).toContain('1 modification sera synchronisée');
    expect(syncBadge('offline', 4)?.hint).toContain('4 modifications seront synchronisées');
  });

  it('distingue le refus d’accès de la panne, que le panneau confond', () => {
    // `denied` and `error` need opposite reactions: check your rights, or copy
    // your work before reloading. Same badge would hide that.
    expect(syncBadge('denied', 0)?.label).toBe('Accès refusé');
    expect(syncBadge('error', 0)?.label).toBe('Erreur');
    expect(syncBadge('denied', 0)?.hint).not.toBe(syncBadge('error', 0)?.hint);
  });

  it('reste discret pendant une connexion ou une écriture en cours', () => {
    // These pass on their own in a second; shouting about them would train the
    // user to ignore the badge.
    expect(syncBadge('connecting', 0)?.label).toBe('Connexion…');
    expect(syncBadge('pending', 2)?.label).toBe('Enregistrement…');
    expect(syncBadge('unconfirmed', 0)?.label).toBe('Enregistrement…');
  });

  it('marque la gravité, pour que le style puisse suivre', () => {
    expect(syncBadge('connecting', 0)?.tone).toBe('quiet');
    expect(syncBadge('offline', 0)?.tone).toBe('warn');
    expect(syncBadge('error', 0)?.tone).toBe('alert');
    expect(syncBadge('denied', 0)?.tone).toBe('alert');
  });
});
