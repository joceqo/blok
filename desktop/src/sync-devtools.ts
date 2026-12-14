/**
 * Expose the document's sync state to the `react-websocket` devtools panel.
 *
 * The panel does not know this library: it duck-types on two global symbols
 * and a handful of methods, so anything can present itself as a client. That
 * is what this adapter does — Blok keeps its own transport, and the panel
 * shows its state.
 *
 * Development only. Nothing here should reach a shipped bundle.
 */

/** Read by the panel as `client[Symbol.for('react-websocket.inspect')]()`. */
export const INSPECT = Symbol.for('react-websocket.inspect');

/** The five statuses the panel colours; Blok has seven. */
type PanelStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

type SyncState = 'connecting' | 'connected' | 'pending' | 'offline' | 'unconfirmed' | 'denied' | 'error';

/**
 * Seven states into five. Two deliberate choices:
 *
 * - `offline` becomes `reconnecting`, not `closed`: Blok reconnects on its
 *   own, and `closed` would tell the reader the session is over.
 * - `denied` and `error` both become `closed`, which is the real loss. They
 *   call for opposite reactions — check your rights, or copy your work before
 *   reloading — and the panel has no way to show the difference. The shell's
 *   own message stays the place where it is readable.
 */
export function panelStatus(state: SyncState): PanelStatus {
  switch (state) {
    case 'connecting':
      return 'connecting';
    case 'connected':
    case 'pending':
    case 'unconfirmed':
      return 'open';
    case 'offline':
      return 'reconnecting';
    default:
      return 'closed';
  }
}

export interface DevtoolsSource {
  url: string;
  state: () => SyncState;
  queued: () => number;
  /** The sentence the shell shows for this state, for Blok's own panel. */
  message?: () => string;
  /** The live connection, re-read on every poll so a reconnection shows. */
  socket?: () => WebSocket | undefined;
  /** Subscribe to incoming messages; returns the way to stop. */
  onMessage?: (listener: () => void) => () => void;
}

/**
 * An object the panel accepts as a client. `isClient` checks for `acquire`,
 * `send` and the presence of `socket` — which may stay undefined, since the
 * panel reads it as `client.socket?.bufferedAmount`.
 *
 * Everything is read through the callbacks: the panel refreshes twice a
 * second, and a snapshot frozen at construction would show the first state
 * forever.
 */
export function devtoolsClient(source: DevtoolsSource) {
  return {
    // A getter, not a value: `isClient` only needs the key to exist, and the
    // panel re-reads it on every poll — so a reconnection shows the new
    // socket instead of a dead one's buffer.
    get socket(): WebSocket | undefined {
      return source.socket?.();
    },
    url: source.url,
    acquire: () => () => {},
    send: () => {},
    /**
     * `isClient` does not test for this, but the panel calls it from an
     * effect and keeps the return value to unsubscribe. Omitting it throws
     * inside React and takes the whole panel down with it.
     */
    on: (event: string, handler: (message: unknown) => void): (() => void) => {
      if (event !== 'message' || !source.onMessage) return () => {};
      return source.onMessage(() => handler(undefined));
    },
    getSnapshot: () => ({ status: panelStatus(source.state()), attempt: 0 }),
    [INSPECT]: () => ({ queued: source.queued() }),
  };
}
