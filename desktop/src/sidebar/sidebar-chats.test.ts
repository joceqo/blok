import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createElement } from 'react';
import { SidebarChats } from './sidebar-chats';

const render = (props: Parameters<typeof SidebarChats>[0]) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(createElement(SidebarChats, props)));
  return { host, done: () => { flushSync(() => root.unmount()); host.remove(); } };
};

describe('sidebar chat list', () => {
  const chats = [
    { id: 'a', title: 'Préparer la revue', excerpt: 'On commence par…' },
    { id: 'b', title: '', excerpt: 'Sans titre encore' },
  ];

  it('lists the conversations, newest first, and opens the one picked', () => {
    const onOpen = vi.fn();
    const { host, done } = render({ chats: () => chats, onOpen });

    const rows = [...host.querySelectorAll('[data-blok-sidebar-chat]')];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Sans titre encore');

    (rows[1] as HTMLButtonElement).click();
    expect(onOpen).toHaveBeenCalledWith('a');
    done();
  });

  it('names a conversation that has no title yet by what was said in it', () => {
    const { host, done } = render({ chats: () => chats, onOpen: vi.fn() });
    const untitled = host.querySelector('[data-blok-sidebar-chat="b"]');
    expect(untitled?.textContent).toContain('Sans titre encore');
    done();
  });

  /**
   * Starting a conversation belongs to the navigation every tab shares, not to
   * this panel. Drawn in both, it appeared twice and at two different
   * indents — and the sidebar shifted under the pointer on the way between
   * tabs, which is the one thing a tab switch must never do.
   */
  it('says so when there are none, and leaves starting one to the shared navigation', () => {
    const { host, done } = render({ chats: () => [], onOpen: vi.fn() });

    expect(host.querySelectorAll('[data-blok-sidebar-chat]')).toHaveLength(0);
    expect(host.querySelector('[data-blok-sidebar-new-chat]')).toBeNull();
    expect(host.querySelector('[data-blok-sidebar-chats-empty]')?.textContent).toContain('assistant');
    done();
  });
});
