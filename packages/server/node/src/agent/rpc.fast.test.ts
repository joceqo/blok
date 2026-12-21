import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { createRpcClient } from './rpc.ts';

/** A stand-in for `codex app-server`: lines in, lines out. */
function wire() {
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const sent: Record<string, unknown>[] = [];
  toServer.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) if (line.trim()) sent.push(JSON.parse(line));
  });
  const client = createRpcClient({ input: fromServer, output: toServer });
  const reply = (id: unknown, result: unknown) => fromServer.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  const fail = (id: unknown, error: unknown) => fromServer.write(JSON.stringify({ jsonrpc: '2.0', id, error }) + '\n');
  const notify = (method: string, params: unknown) => fromServer.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  return { client, sent, reply, fail, notify };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

it('pairs each answer with the call that asked for it, whatever order they arrive in', async () => {
  const { client, sent, reply } = wire();

  const first = client.call('thread/start', { ephemeral: false });
  const second = client.call('account/read', {});
  await settle();

  expect(sent.map((m) => m.method)).toEqual(['thread/start', 'account/read']);
  // Answered BACKWARDS: a client that assumed order would hand each caller the other's result.
  reply(sent[1].id, { account: { planType: 'pro' } });
  reply(sent[0].id, { thread: { id: 'th-1' } });

  await expect(first).resolves.toEqual({ thread: { id: 'th-1' } });
  await expect(second).resolves.toEqual({ account: { planType: 'pro' } });
});

it('rejects with what the server refused, instead of hanging forever', async () => {
  const { client, sent, fail } = wire();
  const call = client.call('turn/start', {});
  await settle();

  fail(sent[0].id, { code: -32600, message: 'no active turn to interrupt' });

  await expect(call).rejects.toThrow(/no active turn to interrupt/);
});

it('delivers notifications to the listener without mistaking them for answers', async () => {
  const { client, notify } = wire();
  const seen: { method: string; params: unknown }[] = [];
  client.onNotification((method, params) => { seen.push({ method, params }); });

  notify('item/agentMessage/delta', { delta: 'bon' });
  notify('item/agentMessage/delta', { delta: 'jour' });
  await settle();

  expect(seen.map((e) => e.method)).toEqual(['item/agentMessage/delta', 'item/agentMessage/delta']);
  expect(seen.map((e) => (e.params as { delta: string }).delta).join('')).toBe('bonjour');
});

it('reassembles a message split across chunk boundaries', async () => {
  const { client, sent } = wire();
  const call = client.call('initialize', {});
  await settle();
  const id = sent[0].id;
  const whole = JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }) + '\n';

  // Sockets split wherever they like; a line-based reader must not lose the seam.
  client.feedForTests(whole.slice(0, 11));
  client.feedForTests(whole.slice(11));

  await expect(call).resolves.toEqual({ ok: true });
});
