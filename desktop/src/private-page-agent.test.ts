import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editPrivatePage } from './private-page-agent';

const budget = {
  title: 'Budget 2027',
  blocks: [
    { id: 'intro', type: 'paragraph', data: { text: 'Prévu : 600 € par mois' } },
    { id: 'old', type: 'paragraph', data: { text: 'Projection fausse' } },
  ],
};
const agent = { id: 'claude', name: 'Claude', kind: 'agent' as const };
const text = (page: { blocks: { id?: string; data: Record<string, unknown> }[] }, id: string): string =>
  JSON.stringify(page.blocks.find((block) => block.id === id)?.data.text ?? null);

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('an agent edits a private page inside the app', () => {
  it('replaces text and deletes a block, as on an ordinary page', async () => {
    const { result, page } = await editPrivatePage(budget, { commands: [
      { name: 'text.replace', args: { id: 'intro', range: 'all', with: 'Prévu : ce qui reste' } },
      { name: 'block.delete', args: { id: 'old' } },
    ] }, agent);

    expect(result).toMatchObject({ ok: true, changed: { removed: ['old'] } });
    expect(page?.blocks.map((block) => block.id)).toEqual(['intro']);
    expect(text(page!, 'intro')).toMatch(/Prévu : ce qui reste/);
    expect(page?.title).toBe('Budget 2027');
  });

  it('renames the page', async () => {
    const { page } = await editPrivatePage(budget, { commands: [{ name: 'doc.setTitle', args: { title: 'Budget 2027 · installation' } }] }, agent);

    expect(page?.title).toBe('Budget 2027 · installation');
  });

  it('changes nothing when a command fails, and says why', async () => {
    const { result, page } = await editPrivatePage(budget, { commands: [{ name: 'block.delete', args: { id: 'missing' } }] }, agent);

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toMatch(/BLOCK_NOT_FOUND|missing/);
    expect(page).toBeNull();
  });

  it('refuses a batch made for another revision of the page', async () => {
    const { result, page } = await editPrivatePage(budget, { commands: [{ name: 'block.delete', args: { id: 'old' } }], expectRevision: 'stale' }, agent);

    expect(result.ok).toBe(false);
    expect(page).toBeNull();
  });
});
