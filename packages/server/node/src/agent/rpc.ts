import type { Readable, Writable } from 'node:stream';

/**
 * A JSON-RPC client over a pair of streams, as `codex app-server` speaks it:
 * one JSON object per line, answers carrying back the id they were asked with,
 * notifications carrying none.
 *
 * Correlation by id is the whole point. The previous route wrote a prompt into
 * an anonymous pipe and read whatever came back, which a wrapper could swallow
 * without anyone noticing — the model was reached with zero input tokens and
 * the editor said "Réponse vide".
 */
export interface RpcClient {
  call(method: string, params?: unknown): Promise<unknown>;
  onNotification(listener: (method: string, params: unknown) => void): () => void;
  /** Feeds raw bytes as if they arrived on the input stream. Tests only. */
  feedForTests(chunk: string): void;
  close(reason: string): void;
}

export interface RpcOptions {
  input: Readable;
  output: Writable;
  /** How long a call may wait before it is given up on. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;

export function createRpcClient(options: RpcOptions): RpcClient {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  const listeners = new Set<(method: string, params: unknown) => void>();
  let nextId = 1;
  // A chunk boundary falls wherever the socket decides, so the tail of a
  // half-arrived line is kept until its newline shows up.
  let buffered = '';
  let closed: string | null = null;

  function handle(line: string): void {
    if (!line.trim()) return;
    let message: { id?: number; result?: unknown; error?: unknown; method?: string; params?: unknown };
    try { message = JSON.parse(line); } catch { return; }

    if (typeof message.id === 'number' && pending.has(message.id)) {
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error !== undefined) {
        const detail = message.error as { message?: string; code?: number } | null;
        waiting.reject(new Error(detail?.message ?? JSON.stringify(message.error)));
      } else {
        waiting.resolve(message.result);
      }
      return;
    }

    // Anything else carrying a method is the server talking on its own:
    // streamed deltas, turn and account events. Never an answer.
    if (typeof message.method === 'string') {
      for (const listener of listeners) listener(message.method, message.params);
    }
  }

  function feed(chunk: string): void {
    buffered += chunk;
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      handle(line);
      newline = buffered.indexOf('\n');
    }
  }

  options.input.setEncoding('utf8');
  options.input.on('data', (chunk: string) => feed(chunk));

  return {
    call(method, params = {}) {
      if (closed !== null) return Promise.reject(new Error(closed));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} n’a pas répondu`));
        }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        options.output.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    onNotification(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    feedForTests(chunk) { feed(chunk); },
    close(reason) {
      closed = reason;
      for (const [, waiting] of pending) {
        clearTimeout(waiting.timer);
        waiting.reject(new Error(reason));
      }
      pending.clear();
      listeners.clear();
    },
  };
}
