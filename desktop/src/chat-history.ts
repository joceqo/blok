import { workspaceKey, type WorkspaceRef } from './workspace-registry';
import type { LinkedChat } from './chat-link';

/**
 * Where a workspace's conversations survive a reload.
 *
 * They used to live only in the panel's memory, so closing the window threw
 * away everything that had been said. Kept per workspace: a chat belongs to
 * the space it was held in, and must not surface in another.
 */
const prefix = 'blok:chat-history:v1:';
/** Newest first, and bounded — a transcript store is not an archive. */
const MAX_CHATS = 40;
/** localStorage gives about 5 MB for everything; this takes a slice, not the lot. */
const MAX_BYTES = 600_000;

export function chatHistory(ref: WorkspaceRef) {
  const key = prefix + workspaceKey(ref);
  return {
    read(): LinkedChat[] {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
        if (!Array.isArray(saved)) return [];
        return saved.filter((chat): chat is LinkedChat =>
          !!chat && typeof chat.id === 'string' && Array.isArray(chat.turns));
      } catch { return []; }
    },
    write(chats: LinkedChat[]): void {
      // Oldest conversations go first when the budget runs out: the one being
      // held right now is the one the reader would miss.
      let kept = chats.slice(-MAX_CHATS);
      while (kept.length) {
        const body = JSON.stringify(kept);
        if (body.length <= MAX_BYTES) {
          try { localStorage.setItem(key, body); return; } catch { /* quota: shed one and retry */ }
        }
        kept = kept.slice(1);
      }
      localStorage.removeItem(key);
    },
  };
}
