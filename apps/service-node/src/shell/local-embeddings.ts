import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * The embedding model that runs on this Mac: llama.cpp's `llama-server --embedding`, started on
 * the first request and stopped once idle, so its memory (about 1 GB for Qwen3-Embedding-0.6B Q8)
 * is only held while pages are being read or a question is asked.
 */
export interface LocalEngine {
  embed(inputs: string[], signal: AbortSignal): Promise<number[][]>;
  status(): { engine: boolean; model: boolean };
}

export interface LocalEngineOptions {
  /** `llama-server` from the bundled llama.cpp build. */
  server: string;
  /** The GGUF weights, installed from the app's Settings. */
  model: string;
  /** Stop the server after this long without a request. */
  idleMs?: number;
  /** Replaces the executable, for a stand-in server in tests. */
  runner?: string[];
}

// The context below holds 2,048 tokens. French runs about four characters a token; a chunk is
// 1,000 characters plus its trail, so this cut only ever touches a pathological passage.
const MAX_CHARS = 6000;
const START_MS = 60_000;

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject).listen(0, '127.0.0.1', () => {
    const address = probe.address();
    probe.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No port'))));
  });
});

export function createLocalEngine(options: LocalEngineOptions): LocalEngine & { stop(): Promise<void>; running(): boolean } {
  const idleMs = options.idleMs ?? 60_000;
  let child: ChildProcess | undefined;
  let origin: Promise<string> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const status = () => ({ engine: existsSync(options.server), model: existsSync(options.model) });

  const stop = async () => {
    clearTimeout(idle);
    const running = child;
    child = undefined;
    origin = undefined;
    if (!running || running.exitCode !== null || running.signalCode !== null) return;
    const exited = new Promise((resolve) => running.once('exit', resolve));
    running.kill('SIGTERM');
    const killer = setTimeout(() => running.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(killer);
  };

  const start = async () => {
    const port = await freePort();
    const args = ['-m', options.model, '--embedding', '--pooling', 'last', '-c', '2048', '-b', '2048', '-ub', '2048',
      '-np', '1', '--host', '127.0.0.1', '--port', String(port), '--offline', '--no-webui'];
    const [command, ...prefix] = options.runner ?? [options.server];
    const started = spawn(command!, [...prefix, ...args], {
      stdio: 'ignore', env: { HOME: process.env.HOME ?? homedir(), PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    });
    child = started;
    let failed: Error | undefined;
    started.once('error', (error) => { failed = error; });
    started.once('exit', () => {
      if (child === started) { child = undefined; origin = undefined; }
    });
    const url = 'http://127.0.0.1:' + port;
    const deadline = Date.now() + START_MS;
    while (Date.now() < deadline) {
      if (failed || started.exitCode !== null || started.signalCode !== null) break;
      const ok = await fetch(url + '/health').then((response) => response.ok, () => false);
      if (ok) return url;
      await delay(100);
    }
    await stop();
    throw new Error('Local embedding server did not start');
  };

  const request = async (inputs: string[], signal: AbortSignal) => {
    const { engine, model } = status();
    if (!engine) throw new Error('Local embedding engine missing');
    if (!model) throw new Error('Local embedding model not installed');
    clearTimeout(idle);
    origin ??= start();
    try {
      const url = await origin;
      signal.throwIfAborted();
      const response = await fetch(url + '/v1/embeddings', {
        method: 'POST', signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: inputs.map((input) => input.slice(0, MAX_CHARS)) }),
      });
      if (!response.ok) throw new Error('Local embedding failed: HTTP ' + response.status);
      const body = await response.json() as { data?: { index: number; embedding: number[] }[] };
      const vectors: number[][] = [];
      for (const item of body.data ?? []) {
        if (!Number.isInteger(item.index) || item.index < 0 || item.index >= inputs.length || vectors[item.index]
          || !Array.isArray(item.embedding) || !item.embedding.every(Number.isFinite)) throw new Error('Invalid embedding');
        vectors[item.index] = item.embedding;
      }
      if (vectors.length !== inputs.length || vectors.includes(undefined as never)) throw new Error('Incomplete embeddings');
      return vectors;
    } finally {
      if (child) {
        idle = setTimeout(() => { void stop(); }, idleMs);
        idle.unref();
      }
    }
  };

  return {
    status,
    stop,
    running: () => !!child,
    // One request at a time: the server has a single slot, and the worker reads one page at a time.
    embed: (inputs, signal) => {
      const next = queue.then(() => request(inputs, signal));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}

/** Where the desktop app keeps the engine and the weights its Settings installed. */
export function localEngineFromEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const server = env.BLOK_EMBEDDING_SERVER;
  if (!server) return undefined;
  return createLocalEngine({
    server,
    model: env.BLOK_EMBEDDING_MODEL || homedir() + '/Library/Caches/Blok/embedding-trial/v1/qwen.gguf',
  });
}
