import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectApi, ProjectSecret, SecretsApi, StoredSecret } from './project-api';
import { mountProjectAtelier, type AtelierOptions } from './project-atelier';
import { must } from './test-helpers';

vi.mock('@pierre/diffs/react', () => ({
  File: ({ file }: { file: { name: string } }) => createElement('pre', null, file.name),
  FileDiff: () => null,
}));
vi.mock('@pierre/diffs', () => ({
  parseDiffFromFile: () => ({}), preloadHighlighter: async () => {}, DEFAULT_THEMES: { dark: 'd', light: 'l' },
  getFiletypeFromFileName: () => 'text',
}));

const ROOT = '/Users/me/Blok/projets/assistant';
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

function projectApi(): ProjectApi {
  return {
    inspect: vi.fn(async () => ({ root: ROOT, name: 'assistant', isGit: false, changed: [] })),
    tree: vi.fn(async () => ({ entries: [], truncated: false })),
    read: vi.fn(),
    diff: vi.fn(),
    log: vi.fn(async () => []),
    actions: vi.fn(async () => []),
    run: vi.fn(async () => 'run-1'),
    cancel: vi.fn(),
  };
}

function secretsApi(declared: ProjectSecret[], stored: StoredSecret[] = [], overrides: Partial<SecretsApi> = {}) {
  const state = { declared, stored };
  const api: SecretsApi = {
    list: vi.fn(async () => state.stored),
    project: vi.fn(async () => state.declared),
    set: vi.fn(async (path: string) => {
      state.declared = state.declared.map((secret) => (secret.path === path ? { ...secret, defined: true } : secret));
    }),
    remove: vi.fn(async (path: string) => {
      state.declared = state.declared.map((secret) => (secret.path === path ? { ...secret, defined: false } : secret));
    }),
    ...overrides,
  };
  return api;
}

const DECLARED: ProjectSecret[] = [
  { env: 'TELEGRAM_TOKEN', path: 'telegram/bot', defined: true },
  { env: 'OPENAI_API_KEY', path: 'openai/perso', defined: false },
];
const STORED: StoredSecret[] = [{
  path: 'telegram/bot', updatedAt: 1797400000000,
  usedBy: [{ name: 'assistant', root: ROOT }, { name: 'relais', root: '/Users/me/relais' }, { name: 'veille', root: '/Users/me/veille' }],
}];

function mount(options: Partial<AtelierOptions>) {
  const host = document.createElement('div');
  document.body.append(host);
  const view = mountProjectAtelier(host, {
    link: { root: '~/Blok/projets/assistant' }, api: projectApi(), onLink: vi.fn(), onUnlink: vi.fn(), ...options,
  });
  lifetimes.push(view);
  return host;
}

const find = <T extends Element = HTMLElement>(selector: string) =>
  vi.waitFor(() => must(document.querySelector<T>(selector), selector));
const button = (name: string, scope: ParentNode = document) =>
  vi.waitFor(() => must([...scope.querySelectorAll('button')].find((item) => item.textContent?.trim() === name), name));
const row = (env: string) => find(`[data-secret-env="${env}"]`);
function type(field: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
async function openPanel() {
  (await find<HTMLButtonElement>('button[aria-label="Secrets du projet"]')).click();
  return find('[data-project-secrets]');
}

describe('project secrets', () => {
  it('has no secrets button without the secrets api', async () => {
    mount({});
    await find('[data-project-header]');
    expect(document.querySelector('button[aria-label="Secrets du projet"]')).toBeNull();
  });

  it('badges the button with the number of missing secrets', async () => {
    mount({ secrets: secretsApi(DECLARED, STORED) });
    const trigger = await find<HTMLButtonElement>('button[aria-label="Secrets du projet"]');
    await vi.waitFor(() => expect(trigger.querySelector('[data-secret-badge]')?.textContent).toBe('1'));
  });

  it('shows no badge when every secret is defined', async () => {
    const secrets = secretsApi([{ env: 'TELEGRAM_TOKEN', path: 'telegram/bot', defined: true }]);
    mount({ secrets });
    const trigger = await find<HTMLButtonElement>('button[aria-label="Secrets du projet"]');
    await vi.waitFor(() => expect(secrets.project).toHaveBeenCalledWith('~/Blok/projets/assistant'));
    expect(trigger.querySelector('[data-secret-badge]')).toBeNull();
  });

  it('lists the declared secrets with their status and the keychain notice', async () => {
    mount({ secrets: secretsApi(DECLARED, STORED) });
    const panel = await openPanel();
    const telegram = await row('TELEGRAM_TOKEN');
    expect(telegram.textContent).toContain('telegram/bot');
    expect(telegram.textContent).toContain('Défini');
    expect((await row('OPENAI_API_KEY')).textContent).toContain('Manquant');
    expect(panel.textContent).toContain('Les valeurs restent dans le trousseau du Mac');
  });

  it('explains how to declare a secret when the project declares none', async () => {
    mount({ secrets: secretsApi([]) });
    const panel = await openPanel();
    await vi.waitFor(() => expect(panel.textContent).toContain('"secrets": { "TELEGRAM_TOKEN": "telegram/bot" }'));
    expect(panel.textContent).toContain('blok.json');
  });

  it('shows the other projects sharing the same secret', async () => {
    mount({ secrets: secretsApi(DECLARED, STORED) });
    await openPanel();
    const telegram = await row('TELEGRAM_TOKEN');
    await vi.waitFor(() => expect(telegram.textContent).toContain('Partagé avec : relais, veille'));
    expect(telegram.textContent).not.toContain('assistant');
    expect((await row('OPENAI_API_KEY')).textContent).not.toContain('Partagé avec');
  });

  it('saves a value through the keychain, clears the field and refreshes, never echoing it', async () => {
    let finish: () => void = () => {};
    const secrets = secretsApi(DECLARED, STORED);
    const set = secrets.set;
    secrets.set = vi.fn((path: string, value: string) => new Promise<void>((resolve) => {
      finish = () => { void set(path, value).then(resolve); };
    }));
    mount({ secrets });
    await openPanel();
    const openai = await row('OPENAI_API_KEY');
    (await button('Définir…', openai)).click();
    const field = await find<HTMLInputElement>('[data-secret-env="OPENAI_API_KEY"] input');
    expect(field.type).toBe('password');
    type(field, 'sk-tres-secret');
    expect(document.body.innerHTML).not.toContain('sk-tres-secret');
    (await button('Enregistrer', openai)).click();
    await vi.waitFor(() => expect(secrets.set).toHaveBeenCalledWith('openai/perso', 'sk-tres-secret'));
    await vi.waitFor(() => expect(openai.textContent).toContain('Touch ID demandé…'));
    const calls = vi.mocked(secrets.project).mock.calls.length;
    finish();
    await vi.waitFor(() => expect(vi.mocked(secrets.project).mock.calls.length).toBeGreaterThan(calls));
    const saved = await row('OPENAI_API_KEY');
    await vi.waitFor(() => expect(saved.textContent).toContain('Défini'));
    await vi.waitFor(() => expect(saved.textContent).toContain('Enregistré'));
    expect(document.body.innerHTML).not.toContain('sk-tres-secret');
    for (const input of document.querySelectorAll('input')) expect(input.value).not.toBe('sk-tres-secret');
  });

  it('shows the error from the Mac when saving fails', async () => {
    const secrets = secretsApi(DECLARED, STORED, {
      set: vi.fn(async () => { throw 'Touch ID refusé.'; }),
    });
    mount({ secrets });
    await openPanel();
    const openai = await row('OPENAI_API_KEY');
    (await button('Définir…', openai)).click();
    type(await find<HTMLInputElement>('[data-secret-env="OPENAI_API_KEY"] input'), 'x');
    (await button('Enregistrer', openai)).click();
    await vi.waitFor(() => expect(openai.textContent).toContain('Touch ID refusé.'));
  });

  it('deletes a defined secret only after confirmation', async () => {
    const secrets = secretsApi(DECLARED, STORED);
    mount({ secrets });
    await openPanel();
    const telegram = await row('TELEGRAM_TOKEN');
    expect([...(await row('OPENAI_API_KEY')).querySelectorAll('button')].map((item) => item.textContent)).not.toContain('Supprimer');
    (await button('Supprimer', telegram)).click();
    expect(secrets.remove).not.toHaveBeenCalled();
    (await button('Confirmer la suppression', telegram)).click();
    await vi.waitFor(() => expect(secrets.remove).toHaveBeenCalledWith('telegram/bot'));
    await vi.waitFor(() => expect(telegram.textContent).toContain('Manquant'));
  });
});
