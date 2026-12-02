import { describe, expect, it } from 'vitest';

import { INSPECT, devtoolsClient, panelStatus } from './sync-devtools';

/**
 * The panel from `react-websocket` only knows five statuses. Blok has seven,
 * so the mapping is where meaning is lost — and the point of these tests is to
 * pin exactly how much, rather than discover it in front of a user.
 */
describe('traduction des états de synchronisation', () => {
  it('montre une connexion vivante quand les écritures sont encore en attente', () => {
    // `pending` and `unconfirmed` both mean "connected, not yet durable".
    // Showing them as anything but open would read as a network failure.
    expect(panelStatus('connected')).toBe('open');
    expect(panelStatus('pending')).toBe('open');
    expect(panelStatus('unconfirmed')).toBe('open');
  });

  it('montre une reconnexion en cours plutôt qu’une fermeture quand on est hors ligne', () => {
    // Blok reconnects by itself, so `closed` would claim the session is over.
    expect(panelStatus('offline')).toBe('reconnecting');
    expect(panelStatus('connecting')).toBe('connecting');
  });

  it('range les deux échecs sous « closed », et c’est la perte assumée', () => {
    // `denied` (no rights) and `error` (sync broken) need opposite reactions
    // from the user, and the panel cannot tell them apart. The message in the
    // shell stays the place where that distinction is readable.
    expect(panelStatus('denied')).toBe('closed');
    expect(panelStatus('error')).toBe('closed');
  });
});

describe('adaptateur pour le panneau', () => {
  it('satisfait le contrat que le panneau teste avant d’afficher une ligne', () => {
    const client = devtoolsClient({ url: 'ws://127.0.0.1:18102/x', state: () => 'connected', queued: () => 0 });

    // isClient = acquire() + send() + "socket" in value. The socket itself may
    // be undefined: the panel reads it with `?.`.
    expect(typeof client.acquire).toBe('function');
    expect(typeof client.send).toBe('function');
    expect('socket' in client).toBe(true);
  });

  it('s’abonne et rend de quoi se désabonner', () => {
    const client = devtoolsClient({ url: 'ws://x', state: () => 'connected', queued: () => 0 });

    // The panel calls `client.on('message', …)` inside an effect and keeps the
    // return value to clean up. Without it the whole panel throws and unmounts
    // — which is exactly how this adapter failed the first time.
    expect(typeof client.on).toBe('function');
    expect(typeof client.on('message', () => {})).toBe('function');
    expect(() => client.on('message', () => {})()).not.toThrow();
  });

  it('rend le tampon de la connexion vivante, pas un zéro figé', () => {
    const live = { bufferedAmount: 77 } as WebSocket;
    const client = devtoolsClient({
      url: 'ws://x', state: () => 'connected', queued: () => 0, socket: () => live,
    });

    // Read through a getter: a reconnection swaps the socket, and a value
    // captured at construction would describe a dead one.
    expect(client.socket?.bufferedAmount).toBe(77);
    expect('socket' in client).toBe(true);
  });

  it('relaie vraiment les messages au panneau', () => {
    const listeners = new Set<() => void>();
    const client = devtoolsClient({
      url: 'ws://x',
      state: () => 'connected',
      queued: () => 0,
      onMessage: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    });

    let seen = 0;
    const stop = client.on('message', () => (seen += 1));
    for (const listener of listeners) listener();
    expect(seen).toBe(1);

    stop();
    for (const listener of listeners) listener();
    // This is what kept the panel's "received" column at zero.
    expect(seen).toBe(1);
  });

  it('rapporte l’état et la file au moment où on le lit, pas à la construction', () => {
    let state: Parameters<typeof panelStatus>[0] = 'connecting';
    let queued = 0;
    const client = devtoolsClient({ url: 'ws://x', state: () => state, queued: () => queued });

    expect(client.getSnapshot().status).toBe('connecting');
    state = 'offline';
    queued = 3;
    // The panel polls twice a second; a snapshot frozen at construction would
    // show the first state forever.
    expect(client.getSnapshot().status).toBe('reconnecting');
    expect(client[INSPECT]().queued).toBe(3);
  });
});
