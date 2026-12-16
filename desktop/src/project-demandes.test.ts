import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Demande, DemandesApi, ProjectApi } from './project-api';
import { mountProjectAtelier, type AtelierOptions } from './project-atelier';
import { must } from './test-helpers';

vi.mock('@pierre/diffs/react', () => ({
  File: ({ file }: { file: { name: string } }) => createElement('pre', null, file.name),
  FileDiff: () => null,
  PatchDiff: ({ patch }: { patch: string }) => createElement('pre', { 'data-patch-diff': '' }, patch),
}));
vi.mock('@pierre/diffs', () => ({
  parseDiffFromFile: () => ({}), preloadHighlighter: async () => {}, DEFAULT_THEMES: { dark: 'd', light: 'l' },
  getFiletypeFromFileName: () => 'text',
}));

const ROOT = '/Users/me/Blok/projets/assistant';
const LINKED = '~/Blok/projets/assistant';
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
  Reflect.deleteProperty(document, 'visibilityState');
  vi.useRealTimers();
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

const NOW = Math.round(Date.now() / 1000);
function demande(id: string, etat: Demande['etat'], extra: Partial<Demande> = {}): Demande {
  return {
    id, etat, creeLe: NOW - 120, majLe: NOW - 60, source: 'telegram', agent: 'claude',
    projet: { nom: 'assistant', root: ROOT }, texte: `texte de ${id}`, fichiers: [], ...extra,
  };
}

const VALIDER = demande('20261216-1452-a1b2', 'a_valider', {
  resume: 'La relance se tait pendant les réunions.',
  fichiers: ['relance/relance.py', 'relance/test_relance.py'],
  tests: { ok: true, resume: '146 tests OK' },
  commit: 'a1b2c3d',
});
const LIST: Demande[] = [
  VALIDER,
  demande('20261216-1400-aaaa', 'en_attente'),
  demande('20261216-1300-bbbb', 'en_cours'),
  demande('20261216-1200-cccc', 'gardee'),
  demande('20261216-1100-dddd', 'annulee'),
  demande('20261216-1000-eeee', 'echec', { erreur: 'Les tests ne passent pas.' }),
];

function demandesApi(initial: Demande[] = LIST, overrides: Partial<DemandesApi> = {}) {
  const state = { list: initial };
  const api: DemandesApi = {
    list: vi.fn(async () => state.list),
    create: vi.fn(async (_root: string, agent: 'claude' | 'codex', texte: string) => {
      state.list = [demande('20261216-1500-ffff', 'en_attente', { agent, texte }), ...state.list];
      return '20261216-1500-ffff';
    }),
    keep: vi.fn(async (id: string) => {
      state.list = state.list.map((item) => (item.id === id ? { ...item, etat: 'gardee' as const } : item));
      return 'Gardée.';
    }),
    cancel: vi.fn(async (id: string) => {
      state.list = state.list.map((item) => (item.id === id ? { ...item, etat: 'annulee' as const } : item));
      return 'Annulée.';
    }),
    diff: vi.fn(async () => ({ text: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n', truncated: false })),
    ...overrides,
  };
  return api;
}

function mount(options: Partial<AtelierOptions>) {
  const host = document.createElement('div');
  document.body.append(host);
  const view = mountProjectAtelier(host, {
    link: { root: LINKED }, api: projectApi(), onLink: vi.fn(), onUnlink: vi.fn(), ...options,
  });
  lifetimes.push(view);
  return host;
}

const find = <T extends Element = HTMLElement>(selector: string) =>
  vi.waitFor(() => must(document.querySelector<T>(selector), selector));
const button = (name: string, scope: ParentNode = document) =>
  vi.waitFor(() => must([...scope.querySelectorAll('button')].find((item) => item.textContent?.trim() === name), name));
const card = (id: string) => find(`[data-demande-id="${id}"]`);
function type(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('project demandes', () => {
  it('has no demandes section without the demandes api', async () => {
    mount({});
    await find('[data-project-header]');
    expect(document.querySelector('[data-project-demandes]')).toBeNull();
  });

  it('sits above the file tree, below the header, with the field, the note and the cards', async () => {
    const demandes = demandesApi();
    mount({ demandes });
    const section = await find('[data-project-demandes]');
    const header = await find('[data-project-header]');
    const tree = await find('.blok-atelier-body');
    expect(header.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.querySelector('textarea')?.getAttribute('placeholder')).toBe('Demander à l’assistant…');
    expect(section.textContent).toContain('Les demandes tournent en arrière-plan, même Blok fermé ; tu peux aussi écrire « assistant : … » sur Telegram.');
    await vi.waitFor(() => expect(demandes.list).toHaveBeenCalledWith(LINKED));
    const labels: Record<string, string> = {
      '20261216-1452-a1b2': 'À valider', '20261216-1400-aaaa': 'En attente', '20261216-1300-bbbb': 'En cours',
      '20261216-1200-cccc': 'Gardée', '20261216-1100-dddd': 'Annulée', '20261216-1000-eeee': 'Échec',
    };
    for (const [id, label] of Object.entries(labels)) {
      const item = await card(id);
      expect(item.querySelector('[data-demande-state]')?.textContent).toBe(label);
      expect(item.textContent).toContain(`texte de ${id}`);
    }
    const failed = await card('20261216-1000-eeee');
    expect(failed.querySelector('[data-demande-state]')?.hasAttribute('data-danger')).toBe(true);
    expect(failed.textContent).toContain('Les tests ne passent pas.');
    expect((await card('20261216-1400-aaaa')).querySelector('[data-demande-state]')?.hasAttribute('data-danger')).toBe(false);
    expect((await card('20261216-1400-aaaa')).textContent).toContain('il y a 2 min');
  });

  it('sends a request with the chosen agent, clears the field and refreshes', async () => {
    const demandes = demandesApi([]);
    mount({ demandes });
    const section = await find('[data-project-demandes]');
    const field = must(section.querySelector('textarea'));
    const send = await button('Envoyer', section);
    expect(send.disabled).toBe(true);
    const claude = await button('Claude', section);
    const codex = await button('Codex', section);
    expect(claude.getAttribute('aria-pressed')).toBe('true');
    codex.click();
    await vi.waitFor(() => expect(codex.getAttribute('aria-pressed')).toBe('true'));
    expect(claude.getAttribute('aria-pressed')).toBe('false');
    type(field, 'fais que la relance se taise');
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    send.click();
    await vi.waitFor(() => expect(demandes.create).toHaveBeenCalledWith(LINKED, 'codex', 'fais que la relance se taise'));
    await vi.waitFor(() => expect(field.value).toBe(''));
    const created = await card('20261216-1500-ffff');
    expect(created.textContent).toContain('En attente');
  });

  it('shows the error from the Mac when sending fails and keeps the text', async () => {
    const demandes = demandesApi([], { create: vi.fn(async () => { throw 'La commande demande est introuvable.'; }) });
    mount({ demandes });
    const section = await find('[data-project-demandes]');
    const field = must(section.querySelector('textarea'));
    type(field, 'fais X');
    (await button('Envoyer', section)).click();
    await vi.waitFor(() => expect(section.querySelector('[role="alert"]')?.textContent).toContain('introuvable'));
    expect(field.value).toBe('fais X');
  });

  it('shows the outcome of a request to validate and keeps it', async () => {
    const demandes = demandesApi();
    mount({ demandes });
    const item = await card(VALIDER.id);
    await vi.waitFor(() => expect(item.textContent).toContain('La relance se tait pendant les réunions.'));
    expect(item.textContent).toContain('relance/relance.py');
    expect(item.textContent).toContain('146 tests OK');
    expect(item.textContent).toContain('a1b2c3d');
    expect([...(await card('20261216-1400-aaaa')).querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Garder');
    (await button('Garder', item)).click();
    await vi.waitFor(() => expect(demandes.keep).toHaveBeenCalledWith(VALIDER.id));
    await vi.waitFor(() => expect(item.querySelector('[data-demande-state]')?.textContent).toBe('Gardée'));
  });

  it('cancels only after an inline confirmation', async () => {
    const demandes = demandesApi();
    mount({ demandes });
    const item = await card(VALIDER.id);
    (await button('Annuler', item)).click();
    await vi.waitFor(() => expect(item.textContent).toContain('Supprimer la branche et ce travail ?'));
    expect(demandes.cancel).not.toHaveBeenCalled();
    (await button('Garder le travail', item)).click();
    await vi.waitFor(() => expect(item.textContent).not.toContain('Supprimer la branche et ce travail ?'));
    (await button('Annuler', item)).click();
    (await button('Confirmer l’annulation', item)).click();
    await vi.waitFor(() => expect(demandes.cancel).toHaveBeenCalledWith(VALIDER.id));
    await vi.waitFor(() => expect(item.querySelector('[data-demande-state]')?.textContent).toBe('Annulée'));
  });

  it('shows the diff of a request with the patch viewer', async () => {
    const demandes = demandesApi();
    mount({ demandes });
    const item = await card(VALIDER.id);
    (await button('Voir le diff', item)).click();
    await vi.waitFor(() => expect(demandes.diff).toHaveBeenCalledWith(VALIDER.id));
    const patch = await find('[data-demande-id="20261216-1452-a1b2"] [data-patch-diff]');
    expect(patch.textContent).toContain('+b');
    (await button('Masquer le diff', item)).click();
    await vi.waitFor(() => expect(item.querySelector('[data-patch-diff]')).toBeNull());
  });

  it('falls back to plain text when the output is not a patch', async () => {
    const demandes = demandesApi(LIST, { diff: vi.fn(async () => ({ text: 'Aucun changement.', truncated: true })) });
    mount({ demandes });
    const item = await card(VALIDER.id);
    (await button('Voir le diff', item)).click();
    const text = await find('[data-demande-id="20261216-1452-a1b2"] [data-demande-diff-text]');
    expect(text.textContent).toContain('Aucun changement.');
    expect(item.textContent).toContain('Diff tronqué');
  });

  it('polls every 5 seconds while visible and open, and stops when hidden, collapsed or unmounted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const demandes = demandesApi();
    mount({ demandes });
    await card(VALIDER.id);
    const calls = () => vi.mocked(demandes.list).mock.calls.length;
    const first = calls();
    vi.advanceTimersByTime(5000);
    await vi.waitFor(() => expect(calls()).toBe(first + 1));
    // Caché : plus de relevé.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(15000);
    expect(calls()).toBe(first + 1);
    // De retour : un relevé tout de suite, puis toutes les 5 s.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(calls()).toBe(first + 2));
    vi.advanceTimersByTime(5000);
    await vi.waitFor(() => expect(calls()).toBe(first + 3));
    // Replié : plus de relevé, la liste disparaît.
    const toggle = await find<HTMLButtonElement>('[data-project-demandes] button[aria-expanded]');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    await vi.waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
    expect(document.querySelector(`[data-demande-id="${VALIDER.id}"]`)).toBeNull();
    vi.advanceTimersByTime(15000);
    expect(calls()).toBe(first + 3);
    toggle.click();
    await card(VALIDER.id);
    const reopened = calls();
    lifetimes.splice(0).forEach((view) => view.destroy());
    vi.advanceTimersByTime(15000);
    expect(calls()).toBe(reopened);
  });
});
