import { expect, it, vi } from 'vitest';
import { createAgentSessions } from './session.ts';

/** A stand-in app-server: records calls, answers them, and can emit events. */
function fakeRpc() {
  const calls: { method: string; params: any }[] = [];
  let emit: (method: string, params: unknown) => void = () => {};
  let threads = 0;
  const rpc = {
    calls,
    emit: (method: string, params: unknown) => { emit(method, params); },
    call: vi.fn(async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: `th-${++threads}` } };
      if (method === 'thread/resume') return { thread: { id: params.threadId } };
      if (method === 'account/read') return { account: { type: 'chatgpt', planType: 'pro', email: 'a@b.c' } };
      return {};
    }),
    onNotification: (listener: (method: string, params: unknown) => void) => { emit = listener; return () => {}; },
    feedForTests: () => {},
    close: () => {},
  };
  return rpc;
}

/** Answers the turn the way the real server does: deltas, then a final item. */
function answer(rpc: ReturnType<typeof fakeRpc>, text: string) {
  rpc.emit('item/agentMessage/delta', { delta: text });
  rpc.emit('item/completed', { item: { type: 'agentMessage', text, phase: 'final_answer' } });
  rpc.emit('turn/completed', {});
}

const methodsOf = (rpc: ReturnType<typeof fakeRpc>) => rpc.calls.map((c) => c.method);

it('keeps one thread for a conversation, so the second question still knows the first', async () => {
  const rpc = fakeRpc();
  const sessions = createAgentSessions({ rpc: rpc as any });

  const first = sessions.ask('chat-a', 'retiens 42');
  await vi.waitFor(() => expect(methodsOf(rpc)).toContain('turn/start'));
  answer(rpc, 'noté');
  expect(await first).toMatchObject({ text: 'noté', threadId: 'th-1' });

  const second = sessions.ask('chat-a', 'quel nombre ?');
  await vi.waitFor(() => expect(rpc.calls.filter((c) => c.method === 'turn/start')).toHaveLength(2));
  answer(rpc, '42');
  expect(await second).toMatchObject({ text: '42', threadId: 'th-1' });

  // THE point: one thread, asked twice. A second thread/start would be a new
  // conversation wearing the same name, and the model would have forgotten.
  expect(rpc.calls.filter((c) => c.method === 'thread/start')).toHaveLength(1);
  expect(rpc.calls.filter((c) => c.method === 'turn/start').every((c) => c.params.threadId === 'th-1')).toBe(true);
});

it('gives separate conversations separate threads', async () => {
  const rpc = fakeRpc();
  const sessions = createAgentSessions({ rpc: rpc as any });

  const a = sessions.ask('chat-a', 'bonjour');
  await vi.waitFor(() => expect(methodsOf(rpc)).toContain('turn/start'));
  answer(rpc, 'salut');
  await a;

  const b = sessions.ask('chat-b', 'bonjour');
  await vi.waitFor(() => expect(rpc.calls.filter((c) => c.method === 'turn/start')).toHaveLength(2));
  answer(rpc, 'salut');

  expect((await b).threadId).toBe('th-2');
});

it('resumes a thread it was told about, rather than starting a new one', async () => {
  const rpc = fakeRpc();
  const sessions = createAgentSessions({ rpc: rpc as any });

  // What a reopened app knows: the conversation's thread id, saved beside it.
  const asked = sessions.ask('chat-a', 'et donc ?', { resumeThreadId: 'th-from-disk' });
  await vi.waitFor(() => expect(methodsOf(rpc)).toContain('turn/start'));
  answer(rpc, 'donc ceci');

  expect(await asked).toMatchObject({ threadId: 'th-from-disk' });
  expect(methodsOf(rpc)).toContain('thread/resume');
  expect(methodsOf(rpc)).not.toContain('thread/start');
});

it('streams the answer as it is written', async () => {
  const rpc = fakeRpc();
  const sessions = createAgentSessions({ rpc: rpc as any });
  const chunks: string[] = [];

  const asked = sessions.ask('chat-a', 'écris', { onDelta: (piece) => chunks.push(piece) });
  await vi.waitFor(() => expect(methodsOf(rpc)).toContain('turn/start'));
  rpc.emit('item/agentMessage/delta', { delta: 'bon' });
  rpc.emit('item/agentMessage/delta', { delta: 'jour' });
  rpc.emit('item/completed', { item: { type: 'agentMessage', text: 'bonjour', phase: 'final_answer' } });
  rpc.emit('turn/completed', {});

  expect(await asked).toMatchObject({ text: 'bonjour' });
  expect(chunks.join('')).toBe('bonjour');
});

/**
 * A plan name alone says nothing about what is left. The window, how much of
 * it is spent and when it resets are what tell a user whether to ask now or
 * wait — and whether a refusal means "retry" or "you are out".
 */
it('reads how much of the subscription window is spent, and when it resets', async () => {
  const rpc = fakeRpc();
  rpc.call = vi.fn(async (method: string) => {
    if (method !== 'account/rateLimits/read') return {};
    return {
      ordinaryUsageAllowed: true,
      rateLimits: {
        primary: { usedPercent: 62, windowDurationMins: 10080, resetsAt: 1796378594 },
        credits: { hasCredits: false, unlimited: false, balance: null },
        planType: 'self_serve_business_prolite',
        spendControlReached: false,
      },
    };
  }) as any;
  const sessions = createAgentSessions({ rpc: rpc as any });

  expect(await sessions.limits()).toEqual({
    usedPercent: 62,
    windowMinutes: 10080,
    resetsAt: 1796378594,
    planType: 'self_serve_business_prolite',
    allowed: true,
    credits: { hasCredits: false, unlimited: false, balance: null },
  });
});

it('names the account the quota belongs to, so a card can show whose it is', async () => {
  const rpc = fakeRpc();
  rpc.call = vi.fn(async (method: string) => {
    if (method === 'account/read') return { account: { type: 'chatgpt', email: 'a@b.c', planType: 'pro', workspaceName: 'Nexenture' } };
    return { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 10 } } };
  }) as any;
  const sessions = createAgentSessions({ rpc: rpc as any });

  const limits = await sessions.limits();

  expect(limits.email).toBe('a@b.c');
  expect(limits.workspaceName).toBe('Nexenture');
});

it('says nothing it was not told, rather than guessing a quota', async () => {
  const rpc = fakeRpc();
  rpc.call = vi.fn(async () => ({ rateLimits: null })) as any;
  const sessions = createAgentSessions({ rpc: rpc as any });

  const limits = await sessions.limits();

  expect(limits.usedPercent).toBeUndefined();
  expect(limits.allowed).toBe(true);
});

it('reads the account so the app can show which subscription is paying', async () => {
  const rpc = fakeRpc();
  const sessions = createAgentSessions({ rpc: rpc as any });

  expect(await sessions.account()).toMatchObject({ type: 'chatgpt', planType: 'pro' });
});
