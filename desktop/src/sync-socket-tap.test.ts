import { describe, expect, it } from 'vitest';

import { socketTap } from './sync-socket-tap';

/** A WebSocket thin enough to drive by hand, with the surface the tap uses. */
class FakeSocket extends EventTarget {
  bufferedAmount = 0;
  sent: string[] = [];
  constructor(readonly url: string) {
    super();
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.dispatchEvent(new Event('close'));
  }
  receive(data: string): void {
    this.dispatchEvent(Object.assign(new Event('message'), { data }));
  }
}

describe('écoute des sockets de synchronisation', () => {
  it('compte les messages reçus par la connexion courante', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.receive('un');
    socket.receive('deux');

    // The whole point: the panel's `received` column was stuck at zero
    // because nothing counted.
    expect(tap.received()).toBe(2);
  });

  it('expose la connexion courante, pour que le tampon soit lisible', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);

    expect(tap.socket()).toBeUndefined();
    const socket = new Tracked('ws://x') as unknown as FakeSocket;
    socket.bufferedAmount = 512;

    expect(tap.socket()?.bufferedAmount).toBe(512);
  });

  it('suit la dernière connexion après une reconnexion', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const first = new Tracked('ws://un') as unknown as FakeSocket;
    first.receive('a');

    const second = new Tracked('ws://deux') as unknown as FakeSocket;

    // A reconnection makes a new socket; reporting the dead one would show a
    // buffer that never drains.
    expect(tap.socket()?.url).toBe('ws://deux');
    // The count is the session's, not the socket's: it must survive the
    // reconnection rather than reset to zero.
    second.receive('b');
    expect(tap.received()).toBe(2);
  });

  it('prévient ses abonnés à chaque message, et les laisse partir', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    let seen = 0;
    const stop = tap.onMessage(() => (seen += 1));
    socket.receive('a');
    stop();
    socket.receive('b');

    expect(seen).toBe(1);
  });

  it('préserve les contrôles statiques de la classe enveloppée', () => {
    const tap = socketTap();
    const Chaos = Object.assign(FakeSocket as unknown as typeof WebSocket, { drop: () => 'coupé' });

    const Tracked = tap.wrap(Chaos) as typeof Chaos & { drop: () => string };

    // Without this, wrapping the chaos class would hide `drop`, `stall` and
    // `configure` — the controls are static members.
    expect(Tracked.drop()).toBe('coupé');
  });
});

describe('journal des messages', () => {
  it('garde le contenu reçu, pas seulement un compteur', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.receive('bonjour');

    const [entry] = tap.log();
    expect(entry?.direction).toBe('in');
    expect(entry?.body).toBe('bonjour');
  });

  it('journalise aussi les envois, sans empêcher l’envoi', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.send('salut');

    // Wrapping `send` must stay transparent: the message still has to leave.
    expect(socket.sent).toEqual(['salut']);
    expect(tap.log()[0]?.direction).toBe('out');
    expect(tap.log()[0]?.body).toBe('salut');
  });

  it('garde les plus récents en tête et borne la mémoire', () => {
    const tap = socketTap({ keep: 3 });
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    for (const body of ['a', 'b', 'c', 'd']) socket.receive(body);

    // Newest first, and the oldest dropped: an unbounded log on a busy
    // document would grow until the tab dies.
    expect(tap.log().map((entry) => entry.body)).toEqual(['d', 'c', 'b']);
  });

  it('tronque un corps démesuré au lieu de le garder entier', () => {
    const tap = socketTap({ keep: 2, maxBody: 10 });
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.receive('x'.repeat(5000));

    expect(tap.log()[0]?.body.length).toBeLessThanOrEqual(11);
  });
});

describe('corps binaires', () => {
  it('décrit un binaire par sa taille, pas par « [object] »', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.dispatchEvent(Object.assign(new Event('message'), { data: new ArrayBuffer(1234) }));

    // The collaboration journal sends CRDT frames, so nearly every message is
    // binary: "[object]" told the reader nothing at all.
    expect(tap.log()[0]?.body).toContain('1234');
    expect(tap.log()[0]?.body).not.toContain('[object');
  });

  it('montre les premiers octets, pour reconnaître le type de message', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.dispatchEvent(Object.assign(new Event('message'), { data: new Uint8Array([0, 1, 171, 255]) }));

    // "binaire · 4 o" says nothing about which message it is. The leading
    // bytes carry the frame type, and that is what a reader needs.
    expect(tap.log()[0]?.body).toContain('00 01 ab ff');
  });

  it('décrit aussi une vue typée par sa taille en octets', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.dispatchEvent(Object.assign(new Event('message'), { data: new Uint8Array(64) }));

    expect(tap.log()[0]?.body).toContain('64');
  });
});

describe('remise à zéro', () => {
  it('vide le journal ET le compteur', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;
    socket.receive('a');
    socket.receive('b');

    tap.clear();

    // Leaving the counter up made "vider" look broken: the list emptied, the
    // figure beside it did not.
    expect(tap.log()).toHaveLength(0);
    expect(tap.received()).toBe(0);
  });
});

describe('extraction du JSON', () => {
  const frame = (text: string) => new TextEncoder().encode(text);

  it('retrouve un objet JSON précédé d’un préfixe binaire', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    // This is the real shape seen on the wire: two framing bytes, then JSON.
    socket.dispatchEvent(Object.assign(new Event('message'), {
      data: frame('kY{"identity":"abc","n":2}'),
    }));

    expect(tap.log()[0]?.json).toContain('"identity"');
    // Pretty-printed, because a wall of one line is what the hex preview
    // already was.
    expect(tap.log()[0]?.json).toContain('\n');
  });

  it('lit aussi un message texte qui est du JSON', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.receive('{"hello":"monde"}');

    expect(tap.log()[0]?.json).toContain('"hello"');
  });

  it('ne prétend rien trouver dans une frame purement binaire', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.dispatchEvent(Object.assign(new Event('message'), {
      data: new Uint8Array([0, 1, 135, 92, 2, 1, 254, 133]),
    }));

    // A CRDT update has no JSON in it; claiming otherwise would be worse than
    // showing nothing.
    expect(tap.log()[0]?.json).toBeUndefined();
  });

  it('ignore une accolade qui n’ouvre pas un objet valide', () => {
    const tap = socketTap();
    const Tracked = tap.wrap(FakeSocket as unknown as typeof WebSocket);
    const socket = new Tracked('ws://x') as unknown as FakeSocket;

    socket.receive('{ceci n’est pas du JSON');

    expect(tap.log()[0]?.json).toBeUndefined();
  });
});
