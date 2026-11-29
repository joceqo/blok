import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { mountWorkspaceRail } from './calendar-workspace-rail';
import type { CalendarStore } from './calendar-store';
import type { CalendarWorkspaces } from './calendar-workspaces';

/** A local store makes no request: the rail is the only thing under test. */
const store = {} as CalendarStore;
function spacesWith(name: string) {
  return {
    activeId: 'home',
    entries: () => [{id: 'home', name, connected: true, visible: true, store, color: '#ad7161'}],
    refresh: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  } as unknown as CalendarWorkspaces;
}
const headButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('.cal-space-head button')!;

// The button already spells the workspace out. A native title repeating it
// pops up over the panel on hover and says nothing the eye has not read.
it('names the workspace once, without a title repeating what is written', () => {
  const host = document.createElement('div');
  const rail = mountWorkspaceRail(host, store, spacesWith('Joceqo home'), () => {});
  const button = headButton(host);
  expect(button.textContent).toContain('Joceqo home');
  expect(button.title).toBe('');
  expect(button.getAttribute('aria-label')).toBe('Sources de Joceqo home');
  rail.destroy();
});

// calendar.css lays every icon out as a block, so without a flex button the
// chevron takes a line of its own and the name drops underneath it.
it('lays the head button out so the chevron sits beside the name', () => {
  const css = readFileSync(resolve(__dirname, './calendar.css'), 'utf8');
  const rule = /\.cal-space-head button\s*\{([^}]*)\}/.exec(css);
  expect(rule, '.cal-space-head button rule').not.toBeNull();
  expect(rule![1]).toMatch(/display:\s*flex/);
  expect(rule![1]).toMatch(/align-items:\s*center/);
});
