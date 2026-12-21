import { workspaceKey, type WorkspaceRef } from './workspace-registry';
import type { ChatFeedback } from '../../src/shell/agent-chat/feedback';

const prefix = (ref: WorkspaceRef) => 'blok:chat-feedback:' + workspaceKey(ref) + ':';
export function saveFeedback(ref: WorkspaceRef, id: string, value: ChatFeedback) {
  const key = prefix(ref) + id;
  try {
    if (value.vote || value.correction || value.confirmation) {
      const previous = localStorage.getItem(key);
      const day = previous ? JSON.parse(previous).day : new Date().toISOString().slice(0, 10);
      localStorage.setItem(
        key,
        JSON.stringify({
          day,
          vote: value.vote,
          reason: value.vote === 'down' ? value.reason : undefined,
          correction: value.correction,
          confirmation: value.confirmation,
        }),
      );
    } else localStorage.removeItem(key);
    window.dispatchEvent(new Event('blok:chat-feedback'));
  } catch {
    /* The conversation still displays its feedback without storage. */
  }
}
export function feedbackTotals(ref: WorkspaceRef, start: string, end: string) {
  const totals = { up: 0, down: 0, corrections: 0, confirmations: 0 };
  const scope = prefix(ref);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(scope)) continue;
    try {
      const item = JSON.parse(localStorage.getItem(key)!);
      if (typeof item.day !== 'string' || item.day < start || item.day > end) continue;
      if (item.vote === 'up') totals.up++;
      if (item.vote === 'down') totals.down++;
      if (item.correction) totals.corrections++;
      if (item.confirmation) totals.confirmations++;
    } catch {
      /* Ignore an unreadable record. */
    }
  }
  return totals;
}

// Persist only identifiers for a confirmed query. Resolve labels, permissions and rows again on replay.
export function databaseReadMemory(
  ref: WorkspaceRef,
): import('../../src/shell/agent-chat/database-tool').ReadMemory {
  const scope = 'blok:confirmed-read:v1:' + workspaceKey(ref) + ':';
  return {
    async key(page, question) {
      if (!page || !crypto.subtle) return '';
      const bytes = new TextEncoder().encode(
        JSON.stringify([page, question.trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ')]),
      );
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return scope + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
    },
    get(key) {
      if (!key.startsWith(scope)) return;
      try {
        const item = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (!item) return;
        if (
          item.expires > Date.now() &&
          typeof item.read?.count === 'boolean' &&
          typeof item.read.query?.page === 'string' &&
          typeof item.read.query.database === 'string' &&
          Array.isArray(item.read.query.filters) &&
          item.read.query.filters.every(
            (f: { column?: string; value?: string }) =>
              typeof f?.column === 'string' && typeof f.value === 'string',
          )
        )
          return item.read;
        localStorage.removeItem(key);
      } catch {
        /* A fresh read is always available. */
      }
    },
    put(key, read) {
      if (!key.startsWith(scope)) return;
      try {
        if (read) localStorage.setItem(key, JSON.stringify({ expires: Date.now() + 30 * 86400000, read }));
        else localStorage.removeItem(key);
      } catch {
        /* Storage is optional. */
      }
    },
  };
}
