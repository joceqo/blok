import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectApi, RunEvent } from './project-api';
import { mountProjectAtelier, type AtelierOptions } from './project-atelier';
import { must } from './test-helpers';

vi.mock('@pierre/diffs/react', () => ({
  File: ({ file }: { file: { name: string; contents: string } }) =>
    createElement('pre', { 'data-test-file': file.name }, file.contents),
  FileDiff: ({ fileDiff }: { fileDiff: { name: string } }) =>
    createElement('div', { 'data-test-diff': fileDiff.name }, 'diff'),
}));
const highlighter = vi.hoisted(() => ({ preload: vi.fn(async () => {}) }));
vi.mock('@pierre/diffs', () => ({
  parseDiffFromFile: (before: { name: string }, after: { name: string }) => ({ name: after.name || before.name }),
  preloadHighlighter: highlighter.preload,
  DEFAULT_THEMES: { dark: 'pierre-dark', light: 'pierre-light' },
  getFiletypeFromFileName: (name: string) => ({ py: 'python', ts: 'typescript' })[name.split('.').pop() ?? ''] ?? 'text',
}));

const lifetimes: Array<{ destroy(): void }> = [];
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  lifetimes.splice(0).forEach((view) => view.destroy());
  document.body.replaceChildren();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fakeApi(overrides: Partial<ProjectApi> = {}) {
  let emit: (event: RunEvent) => void = () => {};
  const api: ProjectApi = {
    inspect: vi.fn(async () => ({
      root: '/Users/me/Blok/projets/assistant', name: 'assistant', isGit: true, branch: 'main',
      head: { id: 'a1b2c3d', summary: 'relais : réponse /attente corrigée', author: 'Joce', time: 1797400000 },
      changed: [{ path: 'attente.py', status: 'M' as const }],
      config: null,
    })),
    tree: vi.fn(async () => ({
      truncated: false,
      entries: [
        { path: 'voix', kind: 'dir' as const, size: 0 },
        { path: 'voix/collegues.py', kind: 'file' as const, size: 10 },
        { path: 'attente.py', kind: 'file' as const, size: 20 },
        { path: 'relance.py', kind: 'file' as const, size: 30 },
      ],
    })),
    read: vi.fn(async (_root: string, path: string) => ({
      path, size: 12, binary: false, text: `# ${path}\nprint("ok")`, tooLarge: false,
    })),
    diff: vi.fn(async (_root: string, path: string) => ({ path, before: 'old', after: 'new' })),
    log: vi.fn(async () => []),
    actions: vi.fn(async () => [{ name: 'Tests', command: 'make test', source: 'blok.json' as const }]),
    run: vi.fn(async (_root: string, _action: string, onEvent: (event: RunEvent) => void) => {
      emit = onEvent;
      return 'run-1';
    }),
    cancel: vi.fn(async () => true),
    ...overrides,
  };
  return { api, emit: (event: RunEvent) => emit(event) };
}

function mount(options: Partial<AtelierOptions>) {
  const host = document.createElement('div');
  document.body.append(host);
  const view = mountProjectAtelier(host, {
    link: { root: '~/Blok/projets/assistant' }, api: fakeApi().api, onLink: vi.fn(), onUnlink: vi.fn(), ...options,
  });
  lifetimes.push(view);
  return { host, view };
}

const find = <T extends Element = HTMLElement>(selector: string) =>
  vi.waitFor(() => must(document.querySelector<T>(selector), selector));
const button = (name: string) =>
  vi.waitFor(() => must([...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name), name));
function type(field: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('project atelier', () => {
  it('asks for a folder when the page is not a project yet', async () => {
    const onLink = vi.fn();
    mount({ link: undefined, onLink });
    const field = await find<HTMLInputElement>('input[aria-label="Chemin du dossier"]');
    type(field, '~/Blok/projets/assistant');
    (await button('Relier le dossier')).click();
    expect(onLink).toHaveBeenCalledWith('~/Blok/projets/assistant');
  });

  it('shows a sub-page the folder of its parent project, without unlinking it', async () => {
    mount({ inheritedFrom: 'assistant' });
    const header = await find('[data-project-header]');
    await vi.waitFor(() => expect(header.textContent).toContain('Projet de « assistant »'));
    expect([...header.querySelectorAll('button')].some((item) => item.textContent?.trim() === 'Délier')).toBe(false);
  });

  it('offers to unlink a page linked on its own', async () => {
    mount({});
    const header = await find('[data-project-header]');
    expect(header.textContent).not.toContain('Projet de');
    await button('Délier');
  });

  it('shows the project, its branch and what changed', async () => {
    mount({});
    const header = await find('[data-project-header]');
    await vi.waitFor(() => expect(header.textContent).toContain('main'));
    expect(header.textContent).toContain('1 modification');
    expect(header.textContent).toContain('relais : réponse /attente corrigée');
    const row = await find('[data-project-path="attente.py"]');
    expect(row.textContent).toContain('M');
    expect(document.querySelector('[data-project-path="voix/collegues.py"]')).not.toBeNull();
  });

  it('opens a file read from disk', async () => {
    const { api } = fakeApi();
    mount({ api });
    (await find<HTMLButtonElement>('[data-project-path="relance.py"]')).click();
    const file = await find('[data-test-file="relance.py"]');
    expect(file.textContent).toContain('print("ok")');
    expect(api.read).toHaveBeenCalledWith('~/Blok/projets/assistant', 'relance.py');
  });

  it('says it is loading while the Mac reads the file', async () => {
    let finish: (value: Awaited<ReturnType<ProjectApi['read']>>) => void = () => {};
    const { api } = fakeApi({
      read: vi.fn(() => new Promise<Awaited<ReturnType<ProjectApi['read']>>>((resolve) => { finish = resolve; })),
    });
    mount({ api });
    (await find<HTMLButtonElement>('[data-project-path="relance.py"]')).click();
    await vi.waitFor(() => expect(document.querySelector('.blok-atelier-view')?.textContent).toBe('Chargement…'));
    finish({ path: 'relance.py', size: 1, binary: false, text: 'x', tooLarge: false });
    await find('[data-test-file="relance.py"]');
  });

  it('warms up syntax colouring for the languages of the project before any file is opened', async () => {
    mount({});
    await vi.waitFor(() => expect(highlighter.preload).toHaveBeenCalledWith({
      themes: ['pierre-dark', 'pierre-light'], langs: ['python'],
    }));
  });

  it('reads a file when the pointer rests on it, so the click shows it at once', async () => {
    const { api } = fakeApi();
    mount({ api });
    const row = await find<HTMLButtonElement>('[data-project-path="relance.py"]');
    row.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    await vi.waitFor(() => expect(api.read).toHaveBeenCalledTimes(1));
    row.click();
    await find('[data-test-file="relance.py"]');
    expect(api.read).toHaveBeenCalledTimes(1);
  });

  it('shows the diff of a changed file', async () => {
    const { api } = fakeApi();
    mount({ api });
    (await find<HTMLButtonElement>('[data-project-path="attente.py"]')).click();
    (await button('Diff')).click();
    await find('[data-test-diff="attente.py"]');
    expect(api.diff).toHaveBeenCalledWith('~/Blok/projets/assistant', 'attente.py');
  });

  it('runs a declared action only after confirmation and streams its output', async () => {
    const fake = fakeApi();
    mount({ api: fake.api });
    (await button('Tests')).click();
    expect(fake.api.run).not.toHaveBeenCalled();
    const confirm = await find('[data-project-confirm]');
    expect(confirm.textContent).toContain('make test');
    (await button('Lancer')).click();
    await vi.waitFor(() => expect(fake.api.run).toHaveBeenCalledWith('~/Blok/projets/assistant', 'Tests', expect.any(Function)));
    fake.emit({ kind: 'stdout', text: '137 tests réussis' });
    fake.emit({ kind: 'exit', code: 0 });
    const output = await find('[data-project-console-output]');
    await vi.waitFor(() => expect(output.textContent).toContain('137 tests réussis'));
    await vi.waitFor(() => expect(output.textContent).toContain('Terminé (code 0)'));
  });

  it('explains an error from the Mac instead of an empty view', async () => {
    const { api } = fakeApi({ inspect: vi.fn(async () => { throw 'Ce chemin sort du dossier personnel.'; }) });
    mount({ api });
    const alert = await find('[role="alert"]');
    expect(alert.textContent).toContain('Ce chemin sort du dossier personnel.');
  });

  it('renders the running app when blok.json declares a local preview', async () => {
    const { api } = fakeApi({
      inspect: vi.fn(async () => ({
        root: '/r', name: 'site', isGit: false, changed: [], config: '{"preview":"http://localhost:5173"}',
      })),
    });
    mount({ api });
    (await button('Aperçu')).click();
    const frame = await find<HTMLIFrameElement>('iframe[title="Aperçu du projet"]');
    expect(frame.src).toBe('http://localhost:5173/');
  });

  it('says the workshop needs the Mac app when there is no native bridge', async () => {
    mount({ api: undefined });
    const note = await find('[data-project-unavailable]');
    expect(note.textContent).toContain('app Blok pour macOS');
  });
});
