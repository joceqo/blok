import { describe, expect, it, vi } from 'vitest';

const options: Array<Record<string, unknown>> = [];
vi.mock('react-websocket/chaos', () => ({
  createChaosWebSocket: (given: Record<string, unknown> = {}) => {
    options.push(given);
    const ChaosSocket = class {};
    return Object.assign(ChaosSocket, {
      drop: () => {},
      stall: () => {},
      inject: () => {},
      configure: () => {},
    });
  },
}));

const { installSyncChaos } = await import('./sync-chaos');

/**
 * The chaos class replaces `WebSocket` itself, so the one thing that must never
 * slip is installing it outside development: every connection in the product
 * would run through a fault injector.
 */
describe('installation du bac à sable réseau', () => {
  it('ne touche à rien hors développement', () => {
    const host = { WebSocket: class Native {} } as unknown as typeof globalThis;
    const native = host.WebSocket;

    const controls = installSyncChaos(host, false);

    expect(host.WebSocket).toBe(native);
    expect(controls).toBeUndefined();
  });

  it('remplace WebSocket et rend les contrôles en développement', () => {
    const host = { WebSocket: class Native {} } as unknown as typeof globalThis;
    const native = host.WebSocket;

    const controls = installSyncChaos(host, true);

    expect(host.WebSocket).not.toBe(native);
    // Blok opens its own socket through the global, so the replacement has to
    // be in place before the first connection — hence installing at boot.
    expect(typeof controls?.drop).toBe('function');
    expect(typeof controls?.stall).toBe('function');
    expect(typeof controls?.configure).toBe('function');
  });

  it('s’installe une seule fois, même rappelée', () => {
    const host = { WebSocket: class Native {} } as unknown as typeof globalThis;

    const first = installSyncChaos(host, true);
    const replaced = host.WebSocket;
    const second = installSyncChaos(host, true);

    // A second install would wrap the fault injector in another one, and the
    // controls handed out earlier would stop reaching live connections.
    expect(host.WebSocket).toBe(replaced);
    expect(second).toBe(first);
  });

  it('expose les contrôles pour la console', () => {
    const host = { WebSocket: class Native {} } as unknown as typeof globalThis & { blokChaos?: unknown };

    installSyncChaos(host, true);

    expect((host as { blokChaos?: unknown }).blokChaos).toBeDefined();
  });
});

describe('la classe enveloppée', () => {
  it('reçoit le WebSocket natif, capturé avant le remplacement', () => {
    options.length = 0;
    const Native = class Native {};
    const host = { WebSocket: Native } as unknown as typeof globalThis;

    installSyncChaos(host, true);

    // Without this, the injector falls back to the global `WebSocket` — which
    // is itself by then — and every connection recurses until the stack blows.
    expect(options[0]?.WebSocket).toBe(Native);
    expect(options[0]?.WebSocket).not.toBe(host.WebSocket);
  });
});

describe('garde-fou', () => {
  it('ne jette pas si l’environnement n’a pas de WebSocket', () => {
    const host = {} as unknown as typeof globalThis;
    expect(() => installSyncChaos(host, true)).not.toThrow();
    vi.restoreAllMocks();
  });
});
