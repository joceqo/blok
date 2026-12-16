import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeDemandesApi, nativeSecretsApi, nativeTerminalApi } from './project-api';

describe('native terminals', () => {
  const invoke = vi.fn(async (command: string) => (command === 'terminal_open' ? 'term-1' : 0));
  beforeEach(() => {
    vi.clearAllMocks();
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
  });
  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    vi.restoreAllMocks();
  });

  it('ends the terminals a previous load of this page left running before opening a new one', async () => {
    const api = nativeTerminalApi();
    await api?.open('/r', 'shell', 80, 24, () => {});
    await api?.open('/r', 'claude', 80, 24, () => {});
    const commands = invoke.mock.calls.map(([command]) => command);
    expect(commands).toEqual(['terminal_reset', 'terminal_open', 'terminal_open']);
  });
});

describe('native secrets', () => {
  const invoke = vi.fn(async () => []);
  beforeEach(() => {
    vi.clearAllMocks();
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
  });
  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  });

  it('maps each call to its native command', async () => {
    const api = nativeSecretsApi();
    await api?.list();
    await api?.project('/r');
    await api?.set('telegram/bot', 'v');
    await api?.remove('telegram/bot');
    expect(invoke.mock.calls.map((call) => [(call as unknown[])[0], (call as unknown[])[1]])).toEqual([
      ['secrets_list', {}],
      ['secrets_project', { root: '/r' }],
      ['secrets_set', { path: 'telegram/bot', value: 'v' }],
      ['secrets_delete', { path: 'telegram/bot' }],
    ]);
  });
});

describe('native demandes', () => {
  const invoke = vi.fn(async () => []);
  beforeEach(() => {
    vi.clearAllMocks();
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke, transformCallback: () => 1 });
  });
  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  });

  it('is absent outside the app for macOS', () => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    expect(nativeDemandesApi()).toBeUndefined();
  });

  it('maps each call to its native command', async () => {
    const api = nativeDemandesApi();
    await api?.list('/r');
    await api?.create('/r', 'codex', 'fais X');
    await api?.keep('20261216-1452-a1b2');
    await api?.cancel('20261216-1452-a1b2');
    await api?.diff('20261216-1452-a1b2');
    expect(invoke.mock.calls.map((call) => [(call as unknown[])[0], (call as unknown[])[1]])).toEqual([
      ['demandes_list', { root: '/r' }],
      ['demande_create', { root: '/r', agent: 'codex', texte: 'fais X' }],
      ['demande_keep', { id: '20261216-1452-a1b2' }],
      ['demande_cancel', { id: '20261216-1452-a1b2' }],
      ['demande_diff', { id: '20261216-1452-a1b2' }],
    ]);
  });
});
