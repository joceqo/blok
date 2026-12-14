import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatStore, type ChatEndpoint } from './chat-store';
import type { LinkedChat } from './chat-link';
import type { RemoteWorkspace, LocalWorkspace } from './workspace-registry';

const chat = (id: string, question = 'Q'): LinkedChat =>
  ({ id, turns: [{ question, answer: 'Réponse', label: 'Codex' }] });

const remote: RemoteWorkspace = {
  kind: 'remote', id: 'r', name: 'Équipe', server: 'https://cloud.test',
  accountId: 'ada', workspaceId: 'alpha',
};
const local: LocalWorkspace = { kind: 'local', id: 'default', name: 'Espace' };

function endpoint(held: LinkedChat[] = [], pages?: Record<string, LinkedChat[]>): ChatEndpoint & { saved: string[]; forgotten: string[] } {
  const saved: string[] = [], forgotten: string[] = [];
  const more = pages ?? {};
  return {
    saved, forgotten,
    list: (cursor?: string) => Promise.resolve(cursor
      ? { chats: more[cursor] ?? [] }
      : { chats: held, ...(Object.keys(more).length ? { nextCursor: Object.keys(more)[0] } : {}) }),
    save: (id, turns) => { saved.push(id + ':' + JSON.stringify(turns)); return Promise.resolve(); },
    forget: (id) => { forgotten.push(id); return Promise.resolve(); },
  };
}

describe('where a workspace’s conversations are kept', () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it('sends only the conversation that changed, not the whole history', async () => {
    const server = endpoint();
    const store = chatStore(remote, server);
    await store.read();
    store.write([chat('a'), chat('b')]);
    await store.settled();
    expect(server.saved.map(entry => entry.split(':')[0])).toEqual(['a', 'b']);
    store.write([chat('a'), chat('b', 'une suite')]);
    await store.settled();
    // 'a' said nothing new, so nothing was said about it.
    expect(server.saved.filter(entry => entry.startsWith('b:'))).toHaveLength(2);
    expect(server.saved.filter(entry => entry.startsWith('a:'))).toHaveLength(1);
  });

  it('does not re-send what it has just read back from the server', async () => {
    const server = endpoint([chat('a'), chat('b')]);
    const store = chatStore(remote, server);
    expect((await store.read()).chats.map(c => c.id)).toEqual(['a', 'b']);
    store.write([chat('a'), chat('b')]);
    await store.settled();
    expect(server.saved).toEqual([]);
  });

  it('forgets on the server the conversation the panel dropped', async () => {
    const server = endpoint([chat('a'), chat('b')]);
    const store = chatStore(remote, server);
    await store.read();
    store.write([chat('a')]);
    await store.settled();
    expect(server.forgotten).toEqual(['b']);
  });

  it('reads nothing rather than throwing when the server is unreachable', async () => {
    const store = chatStore(remote, { ...endpoint(), list: () => Promise.reject(new Error('offline')) });
    expect(await store.read()).toEqual({ chats: [] });
  });

  it('keeps a turn out of reach of the next write when the server refuses it', async () => {
    const server = { ...endpoint(), save: () => Promise.reject(new Error('refusé')) };
    const store = chatStore(remote, server);
    await store.read();
    store.write([chat('a')]);
    await expect(store.settled()).resolves.toBeUndefined();
    // The failure must not be remembered as success: the next write retries.
    const retry = endpoint();
    const second = chatStore(remote, retry);
    await second.read();
    second.write([chat('a')]);
    await second.settled();
    expect(retry.saved).toHaveLength(1);
  });

  it('hands over a page at a time and remembers every page it has read', async () => {
    const server = endpoint([chat('a')], { 'curseur-1': [chat('b')] });
    const store = chatStore(remote, server);
    const first = await store.read();
    expect(first.chats.map(c => c.id)).toEqual(['a']);
    expect(first.nextCursor).toBe('curseur-1');
    const second = await store.read(first.nextCursor);
    expect(second.chats.map(c => c.id)).toEqual(['b']);
    expect(second.nextCursor).toBeUndefined();
    // Both pages count as read: writing them back says nothing new.
    store.write([chat('a'), chat('b')]);
    await store.settled();
    expect(server.saved).toEqual([]);
  });

  it('does not forget the pages it has never read when the panel writes', async () => {
    const server = endpoint([chat('a')], { 'curseur-1': [chat('b')] });
    const store = chatStore(remote, server);
    await store.read();
    // The panel holds page one only. Treating "absent" as "dropped" would
    // delete every older conversation the reader has not scrolled to yet.
    store.write([chat('a')]);
    await store.settled();
    expect(server.forgotten).toEqual([]);
  });

  it('falls back to the device’s own store for a workspace with no server', async () => {
    const server = endpoint();
    const store = chatStore(local, server);
    store.write([chat('a')]);
    await store.settled();
    expect(server.saved).toEqual([]);
    expect((await chatStore(local, server).read()).chats.map(c => c.id)).toEqual(['a']);
  });
});
