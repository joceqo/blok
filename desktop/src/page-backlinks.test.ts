import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backlinksIn, mountPageBacklinks, type PageBacklink } from './page-backlinks';

const links: PageBacklink[] = [
  { page: 'moi', title: 'Moi', icon: '🪞', block: 'm1', mentions: 1 },
  { page: 'notes', title: 'Notes', block: 'n1', mentions: 3 },
];
const mount = (load: () => Promise<PageBacklink[]>, open = vi.fn()) => {
  const title = document.createElement('h1');
  document.body.append(title);
  const handle = mountPageBacklinks(title, { load, open });
  return { title, handle, open };
};
const host = () => document.querySelector<HTMLElement>('[data-desktop-page-backlinks]');
const button = () => host()?.querySelector<HTMLButtonElement>('button[aria-expanded]') ?? null;

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('backlinks under the page title', () => {
  it('says how many pages link here, right after the title', async () => {
    const { title } = mount(async () => links);

    await vi.waitFor(() => expect(button()?.textContent).toMatch(/2 rétroliens/));
    expect(title.nextElementSibling).toBe(host());
    expect(button()!.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows nothing when no page links here, or when the list cannot be read', async () => {
    mount(async () => []);
    await Promise.resolve();
    await vi.waitFor(() => expect(host()?.hidden).toBe(true));

    document.body.replaceChildren();
    mount(async () => { throw new Error('hors ligne'); });
    await vi.waitFor(() => expect(host()?.hidden).toBe(true));
  });

  it('lists each page with its emoji and opens it at the mention', async () => {
    const { open } = mount(async () => links);
    await vi.waitFor(() => expect(button()).not.toBeNull());

    button()!.click();
    const rows = [...host()!.querySelectorAll<HTMLButtonElement>('[data-desktop-backlink]')];

    expect(button()!.getAttribute('aria-expanded')).toBe('true');
    expect(rows.map((row) => row.textContent)).toEqual(['🪞Moi', 'Notes3']);
    rows[1]!.click();
    expect(open).toHaveBeenCalledWith('notes', 'n1');
  });

  it('says one backlink in the singular, and reloads on demand', async () => {
    let answer = [links[0]!];
    const { handle } = mount(async () => answer);
    await vi.waitFor(() => expect(button()?.textContent).toMatch(/1 rétrolien$/));

    answer = links;
    handle.refresh();

    await vi.waitFor(() => expect(button()?.textContent).toMatch(/2 rétroliens/));
  });

  it('removes itself', async () => {
    const { handle } = mount(async () => links);
    await vi.waitFor(() => expect(button()).not.toBeNull());

    handle.destroy();

    expect(host()).toBeNull();
  });
});

describe('backlinks of a workspace on disk, with no server', () => {
  it('reads every other page and keeps those that mention or link to the page', async () => {
    const documents: Record<string, unknown> = {
      budget: { blocks: [{ id: 'b1', type: 'paragraph', data: { text: [{ embed: { page: { id: 'budget' } } }] } }] },
      moi: { blocks: [
        { id: 'm1', type: 'paragraph', data: { text: [{ text: 'voir ' }, { embed: { page: { id: 'budget' } } }] } },
        { id: 'm2', type: 'page-link', data: { pageId: 'budget' } },
      ] },
      notes: { blocks: [{ id: 'n1', type: 'paragraph', data: { text: 'rien' } }] },
      ancien: { blocks: [{ id: 'a1', type: 'paragraph', data: { text: 'voir <a data-blok-page-id="budget">Budget</a>' } }] },
    };
    const pages = [{ id: 'budget', title: 'Budget' }, { id: 'moi', title: 'Moi', icon: '🪞' }, { id: 'notes', title: 'Notes' }, { id: 'ancien', title: 'Ancien' }];

    const found = await backlinksIn(pages, async (id) => JSON.stringify(documents[id] ?? null), 'budget', new AbortController().signal);

    expect(found).toEqual([
      { page: 'ancien', title: 'Ancien', block: 'a1', mentions: 1 },
      { page: 'moi', title: 'Moi', icon: '🪞', block: 'm1', mentions: 2 },
    ]);
  });
});
