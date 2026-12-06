/**
 * A network sandbox for the collaboration socket, in development.
 *
 * `createChaosWebSocket` returns a real `WebSocket` class — `typeof WebSocket &
 * ChaosControls` — so swapping it into the global makes every connection Blok
 * opens go through a fault injector, without Blok knowing or changing. The
 * controls then cut, stall, slow or feed that connection by hand.
 *
 * Install it at boot: the swap has to happen before the first connection.
 */
import { createChaosWebSocket } from 'react-websocket/chaos';

import { syncTap } from './sync-socket-tap';

type Chaos = ReturnType<typeof createChaosWebSocket>;
type Host = typeof globalThis & { blokChaos?: Chaos };

/**
 * Swap the global `WebSocket` for a fault-injecting one and hand back its
 * controls, in development only.
 *
 * @param host Where the global lives. Injected so a test can watch the swap.
 * @param development Whether this build is a development one.
 */
export function installSyncChaos(host: typeof globalThis, development: boolean): Chaos | undefined {
  if (!development) return undefined;

  // The handle doubles as the "already installed" mark, and it lives on the
  // host rather than in this module: installing twice would wrap one injector
  // inside another, and the controls handed out first would stop reaching
  // live connections.
  const already = (host as Host).blokChaos;
  if (already) return already;
  if (!('WebSocket' in host)) return undefined;

  // Captured BEFORE the swap and passed explicitly. The injector otherwise
  // falls back to the global `WebSocket` to make its real connection — which
  // by then is itself, and every connection recurses until the stack blows.
  const native = host.WebSocket;
  const chaos = createChaosWebSocket({ WebSocket: native });

  // Wrapped once more so every connection is observed. The proxy forwards the
  // static controls, so `blokChaos.drop()` still reaches the injector.
  host.WebSocket = syncTap.wrap(chaos) as typeof host.WebSocket;
  // Reachable from the console, which is where these controls are meant to be
  // used: `blokChaos.drop()`, `blokChaos.stall()`, `blokChaos.configure(…)`.
  (host as Host).blokChaos = chaos;
  return chaos;
}
