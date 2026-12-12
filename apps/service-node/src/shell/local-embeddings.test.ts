import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalEngine } from './local-embeddings.ts';

/**
 * A stand-in for llama.cpp's `llama-server --embedding`: same command line, same /health and
 * /v1/embeddings, vectors in reverse order like a real batch may return them. It writes one line
 * per start and per request next to the model file, so the test sees what the engine did.
 */
const fake = `
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
const args = process.argv.slice(2);
const at = (flag) => args[args.indexOf(flag) + 1];
const log = at('-m') + '.log';
appendFileSync(log, JSON.stringify({ start: args }) + '\\n');
let ready = false;
setTimeout(() => { ready = true; }, 150);
createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(ready ? 200 : 503).end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; }).on('end', () => {
    const { input } = JSON.parse(body);
    appendFileSync(log, JSON.stringify({ input }) + '\\n');
    const data = input.map((text, index) => ({ index, embedding: Array.from({ length: 1024 }, (_, i) => i === text.length % 1024 ? 1 : 0) }));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: data.reverse() }));
  });
}).listen(Number(at('--port')), at('--host'));
`;

describe('createLocalEngine', () => {
  let dir: string;
  let model: string;
  let script: string;
  const log = async () => (await readFile(model + '.log', 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const engine = (idleMs = 60_000) => createLocalEngine({ server: script, model, idleMs, runner: [process.execPath, script] });

  beforeEach(async () => {
    vi.clearAllMocks();
    dir = await mkdtemp(join(tmpdir(), 'blok-local-embed-'));
    model = join(dir, 'qwen.gguf');
    script = join(dir, 'llama-server.mjs');
    await writeFile(model, 'weights');
    await writeFile(script, fake);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('starts llama-server on the first request and returns the vectors in input order', async () => {
    const local = engine();
    try {
      const vectors = await local.embed(['a', 'bb', 'ccc'], new AbortController().signal);

      expect(vectors.map((vector) => vector.indexOf(1))).toEqual([1, 2, 3]);
      const [start, request] = await log();
      expect(start.start).toEqual(expect.arrayContaining(['--embedding', '--pooling', 'last', '-m', model, '--host', '127.0.0.1', '--offline']));
      expect(request).toEqual({ input: ['a', 'bb', 'ccc'] });
    } finally {
      await local.stop();
    }
  });

  it('keeps one server for a run of requests, then gives the memory back once idle', async () => {
    const local = engine(300);
    await local.embed(['un'], new AbortController().signal);
    await local.embed(['deux'], new AbortController().signal);
    expect((await log()).filter((line) => line.start)).toHaveLength(1);
    expect(local.running()).toBe(true);

    await vi.waitFor(() => expect(local.running()).toBe(false), { timeout: 3000 });

    await local.embed(['trois'], new AbortController().signal);
    expect((await log()).filter((line) => line.start)).toHaveLength(2);
    await local.stop();
    expect(local.running()).toBe(false);
  });

  it('says the model is missing and starts nothing without it', async () => {
    await rm(model);
    const local = engine();

    expect(local.status()).toEqual({ engine: true, model: false });
    await expect(local.embed(['x'], new AbortController().signal)).rejects.toThrow(/model/i);
    expect(await log()).toEqual([]);
  });

  it('cuts a passage the model could not read whole', async () => {
    const local = engine();
    try {
      await local.embed(['é'.repeat(20_000)], new AbortController().signal);
      const request = (await log()).find((line) => line.input);
      expect(request.input[0].length).toBeLessThanOrEqual(6000);
    } finally {
      await local.stop();
    }
  });
});
