import { expect, it, vi, afterEach } from 'vitest';
import { createAgentRoutes } from './service.ts';

const sessions = (over: Partial<Record<string, unknown>> = {}) => ({
  ask: vi.fn(async () => ({ text: 'bonjour', threadId: 'th-1' })),
  account: vi.fn(async () => ({ type: 'chatgpt', planType: 'pro' })),
  limits: vi.fn(async () => ({ usedPercent: 62, resetsAt: 1796378594, allowed: true })),
  threadOf: vi.fn(() => 'th-1'),
  forget: vi.fn(),
  ...over,
}) as any;

const post = (routes: ReturnType<typeof createAgentRoutes>, path: string, body: unknown) =>
  routes.handle(new Request(`http://local${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));

afterEach(() => { vi.restoreAllMocks(); });

it('answers which subscription is paying, so the app can show it', async () => {
  const routes = createAgentRoutes({ sessions: sessions() });

  const response = await routes.handle(new Request('http://local/account'));

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({ type: 'chatgpt', planType: 'pro' });
});

/**
 * The shell runs in a Tauri webview, which calls itself `tauri://localhost`,
 * not the public origin the supervisor hands out. Allowing only the latter
 * refused the very caller this service exists for — and without the matching
 * header the browser would have dropped the answer even once allowed.
 */
it('lists every provider it can speak for, each with what it actually knows', async () => {
  const routes = createAgentRoutes({
    sessions: sessions(),
    readClaude: async () => ({ allowed: true, email: 'a@b.c', planType: 'team' }),
  });

  const body = await (await routes.handle(new Request('http://local/providers'))).json() as any[];

  expect(body.map((entry) => entry.provider)).toEqual(['Codex', 'Claude Code']);
  expect(body[0]).toMatchObject({ usedPercent: 62 });
  // Claude Code reports no quota, so the entry carries none — the card draws
  // an account without a bar instead of a bar standing for nothing.
  expect(body[1]).toMatchObject({ provider: 'Claude Code', planType: 'team' });
  expect(body[1].usedPercent).toBeUndefined();
});

it('leaves out a provider nobody is signed in to', async () => {
  const routes = createAgentRoutes({ sessions: sessions(), readClaude: async () => undefined });

  const body = await (await routes.handle(new Request('http://local/providers'))).json() as any[];

  expect(body.map((entry) => entry.provider)).toEqual(['Codex']);
});

it('serves a caller it was told to allow, and says so in a header', async () => {
  const routes = createAgentRoutes({ sessions: sessions(), allowedOrigins: ['tauri://localhost', 'http://127.0.0.1:1234'] });

  const response = await routes.handle(new Request('http://local/limits', { headers: { origin: 'tauri://localhost' } }));

  expect(response.status).toBe(200);
  expect(response.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
});

it('turns away a caller from anywhere else, so no page can spend the subscription', async () => {
  const routes = createAgentRoutes({ sessions: sessions(), allowedOrigins: ['tauri://localhost'] });

  const response = await routes.handle(new Request('http://local/limits', { headers: { origin: 'https://ailleurs.example' } }));

  expect(response.status).toBe(403);
});

it('still answers a caller that sends no origin at all', async () => {
  const routes = createAgentRoutes({ sessions: sessions(), allowedOrigins: ['tauri://localhost'] });

  expect((await routes.handle(new Request('http://local/limits'))).status).toBe(200);
});

it('answers how much of the subscription is left, so the app can warn before a refusal', async () => {
  const routes = createAgentRoutes({ sessions: sessions() });

  const response = await routes.handle(new Request('http://local/limits'));

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({ usedPercent: 62, allowed: true });
});

it('carries the conversation id through, so the thread is reused', async () => {
  const spy = sessions();
  const routes = createAgentRoutes({ sessions: spy });

  await post(routes, '/ask', { conversationId: 'chat-a', text: 'salut', resumeThreadId: 'th-old' });

  expect(spy.ask).toHaveBeenCalledWith('chat-a', 'salut', expect.objectContaining({ resumeThreadId: 'th-old' }));
});

it('streams the answer, and ends by naming the thread to keep', async () => {
  const spy = sessions({
    ask: vi.fn(async (_id: string, _text: string, options: any) => {
      options.onDelta('bon'); options.onDelta('jour');
      return { text: 'bonjour', threadId: 'th-7' };
    }),
  });
  const routes = createAgentRoutes({ sessions: spy });

  const response = await post(routes, '/ask', { conversationId: 'chat-a', text: 'salut' });
  const body = await response.text();

  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(body).toContain('"delta":"bon"');
  // The thread id is what the app writes beside the conversation; without it
  // the next launch starts a new thread and the context is gone.
  expect(body).toContain('"threadId":"th-7"');
  expect(body).toContain('"text":"bonjour"');
});

it('reports a refusal as an event rather than a dead stream', async () => {
  const routes = createAgentRoutes({
    sessions: sessions({ ask: vi.fn(async () => { throw new Error('quota atteint'); }) }),
  });

  const body = await (await post(routes, '/ask', { conversationId: 'c', text: 'x' })).text();

  expect(body).toContain('quota atteint');
  expect(body).toContain('error');
});

it('refuses a request that names no conversation, instead of inventing one', async () => {
  const routes = createAgentRoutes({ sessions: sessions() });

  const response = await post(routes, '/ask', { text: 'salut' });

  expect(response.status).toBe(400);
});

/**
 * The service has no secret: what keeps a web page out is the origin check,
 * and a page that rebinds its own name to 127.0.0.1 sends no Origin on a GET.
 * The Host it sends is still its own name, so that is what turns it away.
 */
it('refuses a request addressed to any host but its own loopback, as a DNS rebinding sends', async () => {
  const routes = createAgentRoutes({ sessions: sessions(), isOwnHost: (host) => host === '127.0.0.1:4000' });

  const rebound = await routes.handle(new Request('http://attacker.example:4000/account'));
  const own = await routes.handle(new Request('http://127.0.0.1:4000/account'));

  expect(rebound.status).toBe(403);
  expect(own.status).toBe(200);
});
