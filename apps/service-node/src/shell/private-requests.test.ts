import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanLine, PrivateRequests, REFUSAL_COOLDOWN, REQUEST_TIMEOUT, type AppMessage } from './private-requests.ts';

const app = { actor: 'joce', workspace: 'w', session: 's', enabled: true };
const unlock = { kind: 'unlock' as const, page: 'p', agent: 'Claude', reason: 'Noter le rendez-vous' };

describe('private page requests from an agent', () => {
  let requests: PrivateRequests;
  let log: ReturnType<typeof vi.fn>;
  let sent: AppMessage[];
  const mount = (window = app) => requests.mount(window, (message) => { sent.push(message); });
  const asked = () => sent.filter((message) => message.type === 'request');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    log = vi.fn();
    requests = new PrivateRequests({ log });
    sent = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('answers approved only when the app says so', async () => {
    mount();
    const answer = requests.ask('joce', 'w', unlock);

    expect(asked()).toMatchObject([{ type: 'request', kind: 'unlock', page: 'p', agent: 'Claude', reason: 'Noter le rendez-vous' }]);
    expect(requests.answer(app, asked()[0]!.id, 'approved')).toBe(true);
    expect(await answer).toEqual({ outcome: 'approved' });
  });

  it('never approves by itself: no answer in a minute is a timeout, and the dialog is closed', async () => {
    mount();
    const answer = requests.ask('joce', 'w', unlock);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT);

    expect(await answer).toEqual({ outcome: 'timeout' });
    expect(sent.at(-1)).toEqual({ type: 'close', id: asked()[0]!.id });
    expect(requests.answer(app, asked()[0]!.id, 'approved')).toBe(false);
  });

  it('says so when the app is not open, or when the setting is off', async () => {
    expect(await requests.ask('joce', 'w', unlock)).toEqual({ outcome: 'no-app' });

    const unmount = mount({ ...app, enabled: false });
    expect(await requests.ask('joce', 'w', unlock)).toEqual({ outcome: 'disabled' });
    expect(await requests.relay('joce', 'w', { kind: 'write', page: 'p', agent: 'Claude', markdown: 'x' })).toBe('disabled');
    expect(asked()).toEqual([]);

    unmount();
    expect(requests.availability('joce', 'w')).toBe('no-app');
  });

  it('asks only the windows of that person and that workspace', async () => {
    mount({ ...app, actor: 'someone-else' });
    mount({ ...app, workspace: 'other' });

    expect(await requests.ask('joce', 'w', unlock)).toEqual({ outcome: 'no-app' });
    expect(asked()).toEqual([]);
  });

  it('takes an answer only from a window it asked', async () => {
    mount();
    const answer = requests.ask('joce', 'w', unlock);
    const id = asked()[0]!.id;

    expect(requests.answer({ ...app, actor: 'someone-else' }, id, 'approved')).toBe(false);
    expect(requests.answer({ ...app, workspace: 'other' }, id, 'approved')).toBe(false);
    expect(requests.answer(app, id, 'refused')).toBe(true);
    expect(await answer).toMatchObject({ outcome: 'refused' });
  });

  it('keeps one request at a time', async () => {
    mount();
    const first = requests.ask('joce', 'w', unlock);

    expect(await requests.ask('joce', 'w', unlock)).toEqual({ outcome: 'busy' });
    expect(await requests.ask('joce', 'w', { ...unlock, page: 'q' })).toEqual({ outcome: 'busy' });
    expect(asked()).toHaveLength(1);

    requests.answer(app, asked()[0]!.id, 'approved');
    await first;
  });

  it('does not ask again for five minutes after a refusal', async () => {
    mount();
    const first = requests.ask('joce', 'w', unlock);
    requests.answer(app, asked()[0]!.id, 'refused');
    expect(await first).toEqual({ outcome: 'refused' });

    await vi.advanceTimersByTimeAsync(REFUSAL_COOLDOWN - 60_000);
    expect(await requests.ask('joce', 'w', unlock)).toEqual({ outcome: 'cooldown', retryIn: 60_000 });
    expect(await requests.ask('joce', 'w', { ...unlock, kind: 'make-private' })).toMatchObject({ outcome: 'cooldown' });
    expect(asked()).toHaveLength(1);

    // Another page is another question.
    const other = requests.ask('joce', 'w', { ...unlock, page: 'q' });
    requests.answer(app, asked()[1]!.id, 'approved');
    await other;

    await vi.advanceTimersByTimeAsync(60_000);
    const again = requests.ask('joce', 'w', unlock);
    expect(asked()).toHaveLength(3);
    requests.answer(app, asked()[2]!.id, 'approved');
    expect(await again).toEqual({ outcome: 'approved' });
  });

  it('gives up when the last window closes', async () => {
    const unmount = mount();
    const answer = requests.ask('joce', 'w', unlock);
    unmount();

    expect(await answer).toEqual({ outcome: 'no-app' });
  });

  it('logs every request with its answer, never the reason', async () => {
    mount();
    const answer = requests.ask('joce', 'w', unlock);
    requests.answer(app, asked()[0]!.id, 'refused');
    await answer;
    await requests.ask('joce', 'w', unlock);

    expect(log.mock.calls.map(([entry]) => entry)).toMatchObject([
      { kind: 'unlock', page: 'p', agent: 'Claude', outcome: 'refused' },
      { kind: 'unlock', page: 'p', agent: 'Claude', outcome: 'cooldown' },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/rendez-vous/);
  });

  it('relays a write and takes only a write answer for it', async () => {
    mount();
    const done = requests.relay('joce', 'w', { kind: 'write', page: 'p', agent: 'Claude', markdown: 'Tension 12/8' });
    expect(asked()).toMatchObject([{ kind: 'write', page: 'p', markdown: 'Tension 12/8' }]);
    requests.answer(app, asked()[0]!.id, 'done');
    expect(await done).toBe('done');

    const wrong = requests.relay('joce', 'w', { kind: 'write', page: 'p', agent: 'Claude', markdown: 'x' });
    requests.answer(app, asked()[1]!.id, 'approved');
    expect(await wrong).toBe('failed');

    const approval = requests.ask('joce', 'w', unlock);
    requests.answer(app, asked()[2]!.id, 'done');
    expect(await approval).toEqual({ outcome: 'failed' });
  });
});

describe('text an agent sends to the screen', () => {
  it('is one bounded line of plain text', () => {
    expect(cleanLine('  Noter\n\tle   bilan\u0000 ', 200)).toBe('Noter le bilan');
    expect(cleanLine('x'.repeat(500), 200)).toHaveLength(200);
    expect(cleanLine(42, 200)).toBe('');
  });
});
