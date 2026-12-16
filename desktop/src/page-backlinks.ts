import { shellLocale, shellText } from './shell-i18n';
import './page-backlinks.css';

/** A page that links to the open one: a mention in its text or a page-link block. */
export interface PageBacklink { page: string; title: string; icon?: string; block: string; mentions: number }

interface PageBacklinksOptions {
  load(signal: AbortSignal): Promise<PageBacklink[]>;
  /** Opens the page that links here, at the block that names this page. */
  open(page: string, block: string): void;
}

/**
 * « N rétroliens » under the page title, as in Notion: the pages that link to this one. A click
 * unfolds the list; a page in it opens at its mention. Nothing shows when no page links here.
 */
export function mountPageBacklinks(title: HTMLElement, options: PageBacklinksOptions) {
  const host = document.createElement('div');
  host.setAttribute('data-desktop-page-backlinks', '');
  host.hidden = true;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  const list = document.createElement('div');
  list.setAttribute('role', 'list');
  list.hidden = true;
  host.append(toggle, list);
  title.after(host);

  let request: AbortController | null = null;
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    list.hidden = !open;
  });

  function render(links: PageBacklink[]): void {
    host.hidden = links.length === 0;
    toggle.textContent = shellText(links.length === 1 ? '{v0} rétrolien' : '{v0} rétroliens', { v0: String(links.length) });
    list.replaceChildren(...links.map((link) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.setAttribute('role', 'listitem');
      row.setAttribute('data-desktop-backlink', '');
      if (link.icon) {
        const icon = document.createElement('span');
        icon.setAttribute('data-desktop-backlink-icon', '');
        icon.textContent = link.icon;
        row.append(icon);
      }
      const name = document.createElement('span');
      name.textContent = link.title || shellText('Sans titre');
      row.append(name);
      if (link.mentions > 1) {
        const count = document.createElement('span');
        count.setAttribute('data-desktop-backlink-count', '');
        count.textContent = String(link.mentions);
        row.append(count);
      }
      row.addEventListener('click', () => options.open(link.page, link.block));
      return row;
    }));
  }

  function refresh(): void {
    request?.abort();
    const current = new AbortController();
    request = current;
    options.load(current.signal).then((links) => {
      if (!current.signal.aborted) render(links);
    }, () => {
      if (!current.signal.aborted) render([]);
    });
  }

  refresh();
  return {
    refresh,
    destroy(): void {
      request?.abort();
      host.remove();
    },
  };
}

/**
 * The backlinks of a workspace with no server: every other page is read and indexed here,
 * with the same rules as the server (mentions and page-link blocks, one per block).
 */
export async function backlinksIn(
  pages: readonly { id: string; title: string; icon?: string }[],
  read: (id: string) => Promise<string | null>,
  target: string,
  signal: AbortSignal,
): Promise<PageBacklink[]> {
  const { pageIndex } = await import('@bloklabs/core/view');
  const found: PageBacklink[] = [];
  for (const page of pages) {
    if (page.id === target) continue;
    signal.throwIfAborted();
    const document: unknown = JSON.parse((await read(page.id)) ?? 'null');
    if (!document) continue;
    const blocks = [...new Set(pageIndex(document as Parameters<typeof pageIndex>[0]).references
      .filter((reference) => reference.pageId === target && reference.sourceBlockId)
      .map((reference) => reference.sourceBlockId as string))];
    if (blocks.length === 0) continue;
    found.push({ page: page.id, title: page.title, ...(page.icon ? { icon: page.icon } : {}), block: blocks[0]!, mentions: blocks.length });
  }
  return found.sort((a, b) => a.title.localeCompare(b.title, shellLocale()) || a.page.localeCompare(b.page));
}
