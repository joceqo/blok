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

describe('what an extension may contribute beyond a tool', () => {
  it('fills a slot, and a broken neighbour does not take its entry away', async () => {
    const loaded = await loadExtensions(endpoint([entry('bad', 'Cassée'), entry('ok')], {
      bad: { default: () => { throw new Error('boum'); } },
      ok: { default: () => ({ slots: { 'shell.headerActions': [{ id: 'sync', render: () => document.createElement('button') }] } }) },
    }), { native: true });

    expect(loaded.slots['shell.headerActions']?.map(e => e.id)).toContain('sync');
    expect(loaded.failures).toHaveLength(1);
  });

  it('takes over a host service, and says which extension did', async () => {
    const upload = () => Promise.resolve('');
    const loaded = await loadExtensions(endpoint([entry('store', 'Stockage')], {
      store: { default: () => ({ services: { uploader: { upload } } }) },
    }), { native: true });

    expect(loaded.services.use('uploader')).toEqual({ upload });
    expect(loaded.services.heldBy('uploader')).toBe('store');
  });

  it('refuses a slot nobody declared without losing the rest of the extension', async () => {
    const loaded = await loadExtensions(endpoint([entry('odd')], {
      odd: { default: () => ({ slots: { 'shell.nowhere': [{ id: 'x', render: () => document.createElement('b') }] } }) },
    }), { native: true });

    // Only what Blok ships is left: the extension published nothing at all.
    expect(loaded.slots['shell.headerActions']?.map(e => e.id)).toEqual(['theme-preview']);
    expect(loaded.failures).toHaveLength(1);
  });
});

describe('painting a slot into the shell', () => {
  it('appends every entry, and takes them all back when asked', async () => {
    const { paintSlot } = await import('./registry');
    const host = document.createElement('div');

    host.append(document.createElement('span'));
    const remove = paintSlot(host, [
      { id: 'a', render: () => { const b = document.createElement('button'); b.textContent = 'A'; return b; } },
      { id: 'b', render: () => { const b = document.createElement('button'); b.textContent = 'B'; return b; } },
    ]);

    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['A', 'B']);
    remove();
    // What the host already had stays: an extension's teardown removes its own
    // nodes, never the surface it was painted into.
    expect(host.querySelectorAll('button')).toHaveLength(0);
    expect(host.querySelector('span')).toBeTruthy();
  });

  it('keeps its neighbours when one entry refuses to render', async () => {
    const { paintSlot } = await import('./registry');
    const host = document.createElement('div');

    paintSlot(host, [
      { id: 'bad', render: () => { throw new Error('boum'); } },
      { id: 'ok', render: () => document.createElement('button') },
    ]);

    expect(host.querySelectorAll('button')).toHaveLength(1);
  });
});

describe('an extension that intercepts', () => {
  it('has its hook run, and a refusal stops the operation', async () => {
    const { OPERATION } = await import('../../../src/components/constants/operations');
    const { HookDenied } = await import('../../../src/shared/extensions/hooks');
    const loaded = await loadExtensions(endpoint([entry('guard', 'Garde')], {
      guard: { default: () => ({ hooks: { 'block.insert': async () => { throw new HookDenied('non'); } } }) },
    }), { native: true });

    await expect(
      loaded.hooks.run(OPERATION.experimental_blockInsert, {}, () => 'inséré'),
    ).rejects.toThrow('non');
  });

  it('fails the whole extension when it hooks an operation nobody declared', async () => {
    const loaded = await loadExtensions(endpoint([entry('odd')], {
      odd: { default: () => ({
        tools: { demo: {} },
        hooks: { 'block.nowhere': async (_input: unknown, next: () => unknown) => next() },
      }) },
    }), { native: true });

    expect(loaded.tools).toEqual({});
    expect(loaded.failures).toHaveLength(1);
  });
});

describe('extensions that ship with Blok', () => {
  it('go through the same door as an installed one, and are there without a server', async () => {
    const loaded = await loadExtensions({
      list: () => Promise.reject(new Error('offline')),
      load: vi.fn(),
    }, { native: true });

    // A bundled extension is not a privileged path: it fills the same slots,
    // through the same registry, and the server being unreachable does not
    // take it away.
    expect(loaded.slots['shell.headerActions']?.map(e => e.id)).toContain('theme-preview');
  });

  it('is replaced, not doubled, when an installed one claims its id', async () => {
    const loaded = await loadExtensions(endpoint([entry('mine')], {
      mine: { default: () => ({ slots: { 'shell.headerActions': [
        { id: 'theme-preview', render: () => { const b = document.createElement('button'); b.textContent = 'À moi'; return b; } },
      ] } }) },
    }), { native: true });

    const entries = loaded.slots['shell.headerActions']?.filter(e => e.id === 'theme-preview') ?? [];

    expect(entries).toHaveLength(1);
    expect(entries[0].render().textContent).toBe('À moi');
  });
});
