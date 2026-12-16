import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeTerminalApi } from './project-api';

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
