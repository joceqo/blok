import { chatHistory } from './chat-history';
import type { LinkedChat } from './chat-link';
import type { WorkspaceRef } from './workspace-registry';

/** One page of a workspace's history. A cursor is handed back only when a
 *  further page exists, so the two facts cannot disagree. */
export interface ChatPage {
  chats: LinkedChat[];
  nextCursor?: string;
}

/**
 * What a workspace's conversations are written to.
 *
 * A space served by a backend — a hosted install, and the desktop app's own
 * embedded server alike — keeps them in its database, beside the pages they
 * are about. Only a workspace that has no backend at all falls back to the
 * device's own store.
 */
export interface ChatEndpoint {
  list(cursor?: string): Promise<ChatPage>;
  save(id: string, turns: LinkedChat['turns']): Promise<unknown>;
  forget(id: string): Promise<unknown>;
}

export interface ChatStore {
  /** Without a cursor, the newest page. With one, the page it points at. */
  read(cursor?: string): Promise<ChatPage>;
  write(chats: LinkedChat[]): void;
  /** Resolves once every write issued so far has been answered. For tests. */
  settled(): Promise<void>;
}

export function chatStore(ref: WorkspaceRef, endpoint: ChatEndpoint): ChatStore {
  if (ref.kind !== 'remote') {
    const device = chatHistory(ref);
    return {
      read: () => Promise.resolve({ chats: device.read() }),
      write: (chats) => { device.write(chats); },
      settled: () => Promise.resolve(),
    };
  }
  /**
   * What the server is believed to hold, by chat: its turns, as written.
   *
   * It accumulates across pages and holds ONLY what has been read. That is
   * what makes a deletion safe: a conversation on a page the reader never
   * scrolled to is not in here, so "absent from this write" can never be
   * mistaken for "the panel dropped it".
   */
  const acknowledged = new Map<string, string>();
  let pending: Promise<unknown> = Promise.resolve();
  // Writes queue behind one another so two turns of the same conversation
  // cannot land out of order and leave the older one as the stored truth.
  const queue = (id: string, body: string, act: () => Promise<unknown>) => {
    pending = pending.then(() => act().then(
      () => { acknowledged.set(id, body); },
      // A refused write stays unacknowledged, so the next one says it again
      // rather than treating a lost turn as already stored.
      () => { acknowledged.delete(id); },
    ));
  };
  return {
    async read(cursor) {
      try {
        const page = await endpoint.list(cursor);
        for (const chat of page.chats) acknowledged.set(chat.id, JSON.stringify(chat.turns));
        return page;
      } catch (error) {
        // The first read happens while the panel is being built, and a server
        // that cannot be reached must not keep it from opening. A later page
        // was asked for by someone pressing a button, so they are told.
        if (cursor !== undefined) throw error;
        return { chats: [] };
      }
    },
    write(chats) {
      const next = new Map(chats.map(chat => [chat.id, JSON.stringify(chat.turns)]));
      for (const [id, body] of next) {
        if (acknowledged.get(id) === body) continue;
        queue(id, body, () => endpoint.save(id, chats.find(chat => chat.id === id)!.turns));
      }
      for (const id of [...acknowledged.keys()]) {
        if (next.has(id)) continue;
        acknowledged.delete(id);
        pending = pending.then(() => endpoint.forget(id).catch(() => undefined));
      }
    },
    settled: () => pending.then(() => undefined),
  };
}
