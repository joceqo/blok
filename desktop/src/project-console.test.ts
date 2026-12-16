import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectApi, TerminalApi, TerminalEvent } from './project-api';
import { mountProjectAtelier } from './project-atelier';
import { closeAllTerminals } from './project-terminals';
import { must } from './test-helpers';

const xterm = vi.hoisted(() => ({ written: [] as Array<string | Uint8Array>, onData: [] as Array<(data: string) => void>, disposed: 0 }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon() {}
    open(host: HTMLElement) { host.setAttribute('data-test-xterm', ''); }
    write(data: string | Uint8Array) { xterm.written.push(data); }
    onData(listener: (data: string) => void) { xterm.onData.push(listener); return { dispose() {} }; }
    focus() {}
    dispose() { xterm.disposed += 1; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock('@pierre/diffs/react', () => ({ File: () => null, FileDiff: () => null }));
vi.mock('@pierre/diffs', () => ({
  parseDiffFromFile: () => ({}), preloadHighlighter: async () => {}, DEFAULT_THEMES: { dark: 'd', light: 'l' },
  getFiletypeFromFileName: () => 'text',
}));

const lifetimes: Array<{ destroy(): void }> = [];
beforeEach(() => {
  vi.clearAllMocks();
  xterm.written = [];
  xterm.onData = [];
  xterm.disposed = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
});
afterEach(() => {
  lifetimes.splice(0).forEach((view) => view.destroy());
  closeAllTerminals();
  document.body.replaceChildren();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function projectApi(overrides: Partial<ProjectApi> = {}): ProjectApi {
  return {
    inspect: vi.fn(async () => ({ root: '/r', name: 'assistant', isGit: false, changed: [] })),
    tree: vi.fn(async () => ({ entries: [], truncated: false })),
    read: vi.fn(),
    diff: vi.fn(),
    log: vi.fn(async () => []),
    actions: vi.fn(async () => []),
    run: vi.fn(async () => 'run-1'),
    cancel: vi.fn(),
    ...overrides,
  };
}

function terminalApi() {
  const listeners = new Map<string, (event: TerminalEvent) => void>();
  let next = 0;
  const api: TerminalApi = {
    open: vi.fn(async (_root: string, _kind: string, _cols: number, _rows: number, onEvent: (event: TerminalEvent) => void) => {
      const id = `pty-${++next}`;
      listeners.set(id, onEvent);
      return id;
    }),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
    close: vi.fn(async () => true),
  };
  return { api, emit: (id: string, event: TerminalEvent) => listeners.get(id)?.(event) };
}

function mount(terminals: TerminalApi, api = projectApi(), root = '~/Blok/projets/assistant') {
  const host = document.createElement('div');
  document.body.append(host);
  const view = mountProjectAtelier(host, { link: { root }, api, terminals, onLink: vi.fn(), onUnlink: vi.fn() });
  lifetimes.push(view);
  return view;
}

const labeled = <T extends HTMLElement = HTMLButtonElement>(label: string) =>
  vi.waitFor(() => must(document.querySelector<T>(`[aria-label="${label}"]`), label));
const sessions = () =>
  [...document.querySelectorAll('[role="tablist"][aria-label="Terminaux"] [role="tab"]')].map((row) => row.getAttribute('data-label'));

async function pick(option: string) {
  const trigger = await labeled('Choisir un terminal ou une action');
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  const item = await vi.waitFor(() =>
    must([...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find((node) => node.textContent?.trim() === option), option));
  item.click();
}

describe('project console, laid out like an editor terminal panel', () => {
  it('opens Claude from the menu in a real terminal, in the project folder', async () => {
    const { api, emit } = terminalApi();
    mount(api);
    await pick('Claude');
    await vi.waitFor(() => expect(api.open).toHaveBeenCalledWith('~/Blok/projets/assistant', 'claude', 80, 24, expect.any(Function)));
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal', 'Claude']));
    expect(document.querySelector('[data-test-xterm]')).not.toBeNull();
    emit('pty-2', { kind: 'data', data: btoa('bonjour') });
    expect(new TextDecoder().decode(xterm.written.at(-1) as Uint8Array)).toBe('bonjour');
    xterm.onData[1]?.('ls\r');
    expect(api.write).toHaveBeenCalledWith('pty-2', 'ls\r');
  });

  it('numbers shells and lists every session on the side', async () => {
    const { api } = terminalApi();
    mount(api);
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal']));
    (await labeled('Nouveau terminal')).click();
    await pick('Codex');
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal', 'Terminal 2', 'Codex']));
    (await labeled('Fermer Codex')).click();
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal', 'Terminal 2']));
    expect(api.close).toHaveBeenCalledWith('pty-3');
    (await labeled('Fermer le terminal actif')).click();
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal']));
  });

  it('keeps a running agent when the workshop is closed and reopened', async () => {
    const { api } = terminalApi();
    const view = mount(api);
    await pick('Claude');
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal', 'Claude']));
    view.destroy();
    lifetimes.splice(lifetimes.indexOf(view), 1);
    mount(api);
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal', 'Claude']));
    expect(api.open).toHaveBeenCalledTimes(2);
    expect(xterm.disposed).toBe(0);
  });

  it('greys out a session whose program ended', async () => {
    const { api, emit } = terminalApi();
    mount(api);
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal']));
    emit('pty-1', { kind: 'exit', code: 0 });
    await vi.waitFor(() =>
      expect(must(document.querySelector('[aria-label="Terminaux"] [role="tab"]')).hasAttribute('data-exited')).toBe(true));
  });

  it('runs a declared action from the menu and shows it in the output section', async () => {
    const run = vi.fn(async () => 'run-1');
    const api = projectApi({
      actions: vi.fn(async () => [{ name: 'Tests', command: 'make test', source: 'blok.json' as const }]),
      run,
    });
    mount(terminalApi().api, api);
    await pick('Lancer Tests');
    const confirm = await vi.waitFor(() => must(document.querySelector('[data-project-confirm]')));
    expect(confirm.textContent).toContain('make test');
    expect(must(document.querySelector('[role="tab"][aria-selected="true"]')).textContent).toBe('Sortie');
  });

  it('opens a shell in the project folder as soon as the panel shows, like an editor', async () => {
    const { api } = terminalApi();
    mount(api);
    await vi.waitFor(() => expect(api.open).toHaveBeenCalledWith('~/Blok/projets/assistant', 'shell', 80, 24, expect.any(Function)));
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal']));
  });

  it('does not reopen a shell the user closed', async () => {
    const { api } = terminalApi();
    mount(api);
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal']));
    (await labeled('Fermer le terminal actif')).click();
    await vi.waitFor(() => expect(sessions()).toEqual([]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.open).toHaveBeenCalledTimes(1);
  });

  it('lets the panel be resized with its handle, by keyboard too', async () => {
    const { api } = terminalApi();
    mount(api);
    const panel = await vi.waitFor(() => must(document.querySelector<HTMLElement>('.blok-atelier-console')));
    const handle = await labeled<HTMLElement>('Redimensionner le panneau');
    expect(handle.getAttribute('role')).toBe('separator');
    const before = Number(handle.getAttribute('aria-valuenow'));
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await vi.waitFor(() => expect(Number(handle.getAttribute('aria-valuenow'))).toBe(before + 24));
    expect(panel.style.height).toBe(`${before + 24}px`);
    handle.dispatchEvent(new PointerEvent('pointerdown', { clientY: 500, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientY: 400 }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientY: 400 }));
    await vi.waitFor(() => expect(panel.style.height).toBe(`${before + 24 + 100}px`));
  });

  it('offers only the actions declared in blok.json, not every package.json script', async () => {
    const api = projectApi({
      actions: vi.fn(async () => [
        { name: 'Tests', command: 'make test', source: 'blok.json' as const },
        { name: 'check', command: "npm run 'check'", source: 'package.json' as const },
      ]),
    });
    mount(terminalApi().api, api);
    const trigger = await labeled('Choisir un terminal ou une action');
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await vi.waitFor(() => expect([...document.querySelectorAll('[role=menuitem]')].map((item) => item.textContent?.trim()))
      .toEqual(['Terminal', 'Claude', 'Codex', 'Lancer Tests']));
  });

  it('shows no output section when the project declares no action', async () => {
    mount(terminalApi().api);
    await vi.waitFor(() => expect(sessions()).toEqual(['Terminal']));
    const sections = [...document.querySelectorAll('[aria-label="Sections du panneau"] [role="tab"]')].map((tab) => tab.textContent);
    expect(sections).toEqual(['Terminal']);
  });

  it('folds the panel down to its bar and maximizes it', async () => {
    const { api } = terminalApi();
    mount(api);
    const panel = await vi.waitFor(() => must(document.querySelector<HTMLElement>('.blok-atelier-console')));
    (await labeled('Replier le panneau')).click();
    await vi.waitFor(() => expect(panel.hasAttribute('data-collapsed')).toBe(true));
    (await labeled('Déplier le panneau')).click();
    (await labeled('Agrandir le panneau')).click();
    await vi.waitFor(() => expect(panel.hasAttribute('data-maximized')).toBe(true));
  });
});
