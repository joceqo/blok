import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadExtensions, type ExtensionEndpoint } from './registry';

const entry = (id: string, name = 'Démo') => ({ id, name, revision: 'r1', manifest: { name } });

function endpoint(listed = [entry('a')], modules: Record<string, unknown> = {}): ExtensionEndpoint {
  return {
    list: () => Promise.resolve(listed),
    load: (id) => id in modules
      ? Promise.resolve(modules[id] as Awaited<ReturnType<ExtensionEndpoint['load']>>)
      : Promise.reject(new Error('introuvable')),
  };
}

describe('loading a workspace’s extensions', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('hands over the tools an extension contributes', async () => {
    class Demo {}
    const loaded = await loadExtensions(endpoint([entry('a')], {
      a: { default: () => ({ tools: { demo: { class: Demo } } }) },
    }), { native: true });

    expect(loaded.tools).toEqual({ demo: { class: Demo } });
    expect(loaded.failures).toEqual([]);
  });

  it('disables the one that throws and keeps its neighbours, so the space opens', async () => {
    class Good {}
    const loaded = await loadExtensions(endpoint([entry('bad', 'Cassée'), entry('ok', 'Bonne')], {
      bad: { default: () => { throw new Error('boum'); } },
      ok: { default: () => ({ tools: { good: { class: Good } } }) },
    }), { native: true });

    expect(loaded.tools).toEqual({ good: { class: Good } });
    expect(loaded.failures).toMatchObject([{ id: 'bad', name: 'Cassée' }]);
  });

  it('publishes nothing at all from an extension that fails halfway', async () => {
    const loaded = await loadExtensions(endpoint([entry('half')], {
      half: { default: () => ({ tools: { one: {} }, get slots() { throw new Error('boum'); } }) },
    }), { native: true });

    // bb's rule: a mount that throws publishes none of its surfaces. Half an
    // extension is worse than none — the reader cannot tell what is missing.
    expect(loaded.tools).toEqual({});
    expect(loaded.failures).toHaveLength(1);
  });

  it('runs no code in a browser tab, where no reader has agreed to it', async () => {
    const load = vi.fn();
    const loaded = await loadExtensions({ list: () => Promise.resolve([entry('a')]), load }, { native: false });

    expect(load).not.toHaveBeenCalled();
    expect(loaded.tools).toEqual({});
    expect(loaded.refused).toMatchObject([{ id: 'a' }]);
  });

  it('opens the space when the server cannot be reached at all', async () => {
    const loaded = await loadExtensions({
      list: () => Promise.reject(new Error('offline')),
      load: vi.fn(),
    }, { native: true });

    expect(loaded.tools).toEqual({});
    expect(loaded.failures).toEqual([]);
  });
});
