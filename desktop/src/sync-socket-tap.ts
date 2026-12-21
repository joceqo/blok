/**
 * Watches the collaboration socket: what it receives, what it sends, and
 * which connection is live.
 *
 * The devtools panel from `react-websocket` only tells you whether a socket is
 * connected. Reading the traffic needs the bytes themselves, so this wraps the
 * `WebSocket` class and keeps a bounded log of both directions.
 *
 * Development only; it is installed alongside the fault injector.
 */

export interface TappedMessage {
  direction: 'in' | 'out';
  body: string;
  at: number;
  /** The JSON this frame carries, pretty-printed, when it carries any. */
  json?: string;
}

export interface TapOptions {
  /** How many messages to keep. The oldest fall off. */
  keep?: number;
  /** Longest body kept, in characters. */
  maxBody?: number;
}

export interface SocketTap {
  /** Wrap a `WebSocket` class so every instance it builds is observed. */
  wrap(Socket: typeof WebSocket): typeof WebSocket;
  /** The connection in use, or undefined before the first one opens. */
  socket(): WebSocket | undefined;
  /** Messages received since the page loaded, across reconnections. */
  received(): number;
  /** The recent traffic, newest first. */
  log(): readonly TappedMessage[];
  /** Forget the traffic so far, without touching the connection. */
  clear(): void;
  /** Called on every message; returns the way to stop. */
  onMessage(listener: () => void): () => void;
}

export function socketTap(options: TapOptions = {}): SocketTap {
  const { keep = 100, maxBody = 2000 } = options;
  let current: WebSocket | undefined;
  let count = 0;
  let messages: TappedMessage[] = [];
  const listeners = new Set<() => void>();

  const PREVIEW_BYTES = 12;

  /** The leading bytes, which carry the frame type. */
  const head = (buffer: ArrayBuffer): string =>
    [...new Uint8Array(buffer).slice(0, PREVIEW_BYTES)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join(' ');

  /**
   * Nearly every collaboration frame is binary — the journal sends CRDT
   * updates, not JSON. Printing `[object]` told the reader nothing, and the
   * size alone does not say which message it is: the leading bytes do.
   */
  const describe = (data: unknown): string => {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return `binaire · ${data.byteLength} o · ${head(data)}`;
    if (ArrayBuffer.isView(data)) {
      const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return `binaire · ${data.byteLength} o · ${head(view.slice().buffer)}`;
    }
    // A Blob's bytes are only readable asynchronously, and the log is read
    // synchronously on every poll — so the size is all it can show.
    if (typeof Blob !== 'undefined' && data instanceof Blob) return `blob · ${data.size} o`;
    return `[${typeof data}]`;
  };

  /** Longest frame we try to read as JSON; beyond that, the hex head is enough. */
  const MAX_JSON_SCAN = 64_000;

  /**
   * Some frames are framing bytes followed by a JSON object — `kY{"identity"…`
   * on the wire. Decoding and parsing from the first brace recovers it; a CRDT
   * update simply fails to parse, which is the answer we want.
   */
  const asJson = (data: unknown): string | undefined => {
    let text: string;
    if (typeof data === 'string') text = data;
    else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (bytes.byteLength > MAX_JSON_SCAN) return undefined;
      text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } else return undefined;

    for (const opener of ['{', '[']) {
      const start = text.indexOf(opener);
      if (start < 0) continue;
      try {
        return JSON.stringify(JSON.parse(text.slice(start)), null, 2);
      } catch {
        // Not JSON after all; a brace can appear anywhere in binary noise.
      }
    }
    return undefined;
  };

  const body = (data: unknown): string => {
    const text = describe(data);
    // A document sync frame can be enormous; keeping it whole would make the
    // log itself the memory problem it is meant to diagnose.
    return text.length > maxBody ? `${text.slice(0, maxBody)}…` : text;
  };

  const note = (direction: 'in' | 'out', data: unknown): void => {
    const json = asJson(data);
    messages = [{ direction, body: body(data), at: Date.now(), ...(json ? { json } : {}) }, ...messages].slice(0, keep);
  };

  return {
    wrap(Socket) {
      // A Proxy on `construct` rather than a subclass: the chaos class carries
      // its controls as static members (`drop`, `stall`, `configure`), and a
      // proxy forwards those untouched instead of hiding them.
      return new Proxy(Socket, {
        construct(target, args, newTarget) {
          const socket = Reflect.construct(target, args, newTarget) as WebSocket;
          current = socket;

          socket.addEventListener('message', (event) => {
            count += 1;
            note('in', (event as MessageEvent).data);
            for (const listener of listeners) listener();
          });

          // `send` is wrapped on the instance, and stays transparent: the
          // original is called with the same arguments and its result passed
          // back, so logging can never swallow a message.
          const send = socket.send.bind(socket);
          socket.send = (data: Parameters<WebSocket['send']>[0]) => {
            note('out', data);
            return send(data);
          };

          return socket;
        },
      });
    },
    socket: () => current,
    // Counted per session, not per socket: a reconnection must not reset it,
    // or the column would read zero every time the network blinks.
    received: () => count,
    log: () => messages,
    clear: () => {
      messages = [];
      count = 0;
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The one tap the app installs. Shared between the fault injector, which
 * wraps the class, and the panel, which reads the traffic — they must observe
 * the same sockets.
 */
export const syncTap = socketTap();
