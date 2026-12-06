import { beforeEach, describe, expect, it } from 'vitest';
import { chatHistory } from './chat-history';
import type { LinkedChat } from './chat-link';

const chat = (id: string, answer = 'Réponse'): LinkedChat =>
  ({ id, turns: [{ question: 'Q', answer, label: 'Codex' }] });

describe('a workspace’s conversations', () => {
  beforeEach(() => localStorage.clear());

  it('are there again after a reload', () => {
    const store = chatHistory({ kind: 'local', id: 'default', name: 'Espace' });
    store.write([chat('a'), chat('b')]);
    expect(chatHistory({ kind: 'local', id: 'default', name: 'Espace' }).read().map(c => c.id))
      .toEqual(['a', 'b']);
  });

  it('do not surface in another workspace', () => {
    chatHistory({ kind: 'local', id: 'default', name: 'Espace' }).write([chat('a')]);
    expect(chatHistory({ kind: 'local', id: 'autre', name: 'Autre' }).read()).toEqual([]);
  });

  it('shed the oldest when the budget runs out, keeping the one being held', () => {
    const store = chatHistory({ kind: 'local', id: 'default', name: 'Espace' });
    const heavy = 'x'.repeat(200_000);
    store.write([chat('vieille', heavy), chat('aussi', heavy), chat('en-cours', heavy)]);
    const kept = store.read().map(c => c.id);
    expect(kept).toContain('en-cours');
    expect(kept).not.toContain('vieille');
  });

  it('reads nothing rather than throwing when the store holds rubbish', () => {
    localStorage.setItem('blok:chat-history:v1:local:default', '{pas du json');
    expect(chatHistory({ kind: 'local', id: 'default', name: 'Espace' }).read()).toEqual([]);
  });
});
