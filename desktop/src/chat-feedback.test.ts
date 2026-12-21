import { afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { databaseReadMemory, feedbackTotals, saveFeedback } from './chat-feedback';
import type { LocalWorkspace } from './workspace-registry';

const ref: LocalWorkspace = { kind: 'local', id: 'one', name: 'Un' };
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps only a scoped fingerprint and query ids, checks expiry, and forgets a correction', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const memory = databaseReadMemory(ref);
  const other = databaseReadMemory({ ...ref, id: 'two' });
  const question = 'Combien de badges pour Alice ?';
  const key = await memory.key('page-a', question);
  const read = {
    query: { page: 'a', database: 'b', filters: [{ column: 'etat', value: 'att' }] },
    count: true,
  };
  memory.put(key, read);
  expect(memory.get(await memory.key('page-a', question.toUpperCase()))).toEqual(read);
  expect(memory.get(await memory.key('page-b', question))).toBeUndefined();
  expect(other.get(key)).toBeUndefined();
  expect(key + localStorage.getItem(key)).not.toContain('Alice');
  memory.put(key, undefined);
  expect(memory.get(key)).toBeUndefined();
  memory.put(key, read);
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 31 * 86400000);
  expect(memory.get(key)).toBeUndefined();
  expect(localStorage.getItem(key)).toBeNull();
});

it('counts the last vote per answer independently from a detected correction', () => {
  saveFeedback(ref, 'answer', { vote: 'up' });
  saveFeedback(ref, 'answer', { vote: 'down', correction: true });
  expect(feedbackTotals(ref, '2000', '2100')).toEqual({ up: 0, down: 1, corrections: 1, confirmations: 0 });
  expect(feedbackTotals({ ...ref, id: 'two' }, '2000', '2100').down).toBe(0);
});
