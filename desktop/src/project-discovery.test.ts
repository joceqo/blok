import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addProject, autoLinkProjects, planProjectLinks, sameRoot } from './project-discovery';
import { linkProject, projectFor, projectPages } from './project-links';

const ASSISTANT = 'd9ea9ef0-ab4e-426d-802d-9266e3463576';
const ROOT = '/Users/joce/Blok/projets/assistant';

describe('planProjectLinks', () => {
  it('links the page a project names in its blok.json', () => {
    const actions = planProjectLinks(
      [{ root: ROOT, name: 'assistant', pageId: ASSISTANT }],
      {},
      [{ id: 'other', title: 'assistant' }, { id: ASSISTANT, title: 'Assistant perso' }],
    );
    expect(actions).toEqual([{ kind: 'link', pageId: ASSISTANT, root: ROOT }]);
  });

  it('links a page with the same title, whatever the case', () => {
    expect(planProjectLinks([{ root: '/h/Blok/projets/Notes', name: 'Notes' }], {}, [{ id: 'n', title: '  notes ' }]))
      .toEqual([{ kind: 'link', pageId: 'n', root: '/h/Blok/projets/Notes' }]);
  });

  it('creates a page named after the folder when nothing matches', () => {
    expect(planProjectLinks([{ root: '/h/Blok/projets/zeta', name: 'zeta' }], {}, [{ id: 'n', title: 'Notes' }]))
      .toEqual([{ kind: 'create', title: 'zeta', root: '/h/Blok/projets/zeta' }]);
  });

  it('does not create a page for a project pinned to a page of another workspace', () => {
    expect(planProjectLinks([{ root: ROOT, name: 'assistant', pageId: ASSISTANT }], {}, [])).toEqual([]);
    expect(planProjectLinks([{ root: ROOT, name: 'assistant', pageId: ASSISTANT }], {}, [{ id: 'a', title: 'Assistant' }]))
      .toEqual([{ kind: 'link', pageId: 'a', root: ROOT }]);
  });

  it('never touches a folder or a page that is already linked', () => {
    const links = { p1: { root: '~/Blok/projets/assistant' }, p2: { root: '/elsewhere/code' } };
    const pages = [{ id: 'p1', title: 'Mon assistant' }, { id: 'p2', title: 'zeta' }, { id: ASSISTANT, title: 'assistant' }];
    expect(planProjectLinks([
      { root: ROOT, name: 'assistant', pageId: ASSISTANT },
      { root: '/h/Blok/projets/zeta', name: 'zeta' },
    ], links, pages)).toEqual([{ kind: 'create', title: 'zeta', root: '/h/Blok/projets/zeta' }]);
  });

  it('skips a pinned page already linked to another folder', () => {
    expect(planProjectLinks([{ root: ROOT, name: 'assistant', pageId: ASSISTANT }],
      { [ASSISTANT]: { root: '/elsewhere' } }, [{ id: ASSISTANT, title: 'assistant' }])).toEqual([]);
  });

  it('gives each page to one folder only', () => {
    expect(planProjectLinks([
      { root: '/h/Blok/projets/notes', name: 'notes' },
      { root: '/h/Blok/projets/Notes', name: 'Notes' },
    ], {}, [{ id: 'n', title: 'Notes' }])).toEqual([
      { kind: 'link', pageId: 'n', root: '/h/Blok/projets/notes' },
      { kind: 'create', title: 'Notes', root: '/h/Blok/projets/Notes' },
    ]);
  });

  it('compares roots with or without ~ and a trailing slash', () => {
    expect(sameRoot('~/Blok/projets/a/', '/Users/x/Blok/projets/a')).toBe(true);
    expect(sameRoot('/Users/x/Blok/projets/a', '/Users/x/Blok/projets/ab')).toBe(false);
    expect(sameRoot('~/a', '~/a')).toBe(true);
  });
});

describe('autoLinkProjects', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    localStorage.clear();
  });

  function native(saved: unknown, discovered: unknown) {
    const invoke = vi.fn(async (command: string) => {
      if (command === 'project_links_load') return JSON.stringify(saved);
      if (command === 'projects_discover') return discovered;
      return undefined;
    });
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke });
    return invoke;
  }

  it('restores saved links, links the pinned page and creates the missing ones, once', async () => {
    native({ 'local:default': { kept: { root: '/kept' } }, other: { x: { root: '/x' } } }, [
      { root: ROOT, name: 'assistant', pageId: ASSISTANT },
      { root: '/h/Blok/projets/zeta', name: 'zeta', pageId: null },
    ]);
    linkProject('local:default', 'kept', '/mine');
    const pages = [{ id: ASSISTANT, title: 'assistant' }, { id: 'kept', title: 'Kept' }];
    const createPage = vi.fn(async (title: string) => {
      pages.push({ id: `new-${title}`, title });
      return `new-${title}`;
    });
    await autoLinkProjects({ scope: 'local:default', pages: () => pages, canCreate: true, createPage });
    expect(projectFor('local:default', 'kept')).toEqual({ root: '/mine' });
    expect(projectFor('other', 'x')).toEqual({ root: '/x' });
    expect(projectFor('local:default', ASSISTANT)).toEqual({ root: ROOT });
    expect(projectFor('local:default', 'new-zeta')).toEqual({ root: '/h/Blok/projets/zeta' });
    expect(createPage).toHaveBeenCalledTimes(1);
    await autoLinkProjects({ scope: 'local:default', pages: () => pages, canCreate: true, createPage });
    expect(createPage).toHaveBeenCalledTimes(1);
    expect(projectPages('local:default').sort()).toEqual([ASSISTANT, 'kept', 'new-zeta'].sort());
  });

  it('only restores links in a workspace where pages cannot be created', async () => {
    const invoke = native({ w: { p: { root: '/p' } } }, [{ root: '/h/Blok/projets/zeta', name: 'zeta' }]);
    const createPage = vi.fn(async () => 'x');
    await autoLinkProjects({ scope: 'w', pages: () => [], canCreate: false, createPage });
    expect(projectFor('w', 'p')).toEqual({ root: '/p' });
    expect(createPage).not.toHaveBeenCalled();
    expect(invoke.mock.calls.map(([command]) => command)).not.toContain('projects_discover');
  });

  it('does nothing outside the app', async () => {
    const createPage = vi.fn(async () => 'x');
    await autoLinkProjects({ scope: 'w', pages: () => [], canCreate: true, createPage });
    expect(createPage).not.toHaveBeenCalled();
  });
});

describe('addProject', () => {
  afterEach(() => localStorage.clear());

  it('creates a page named after the folder and links it', async () => {
    const createPage = vi.fn(async () => 'new');
    const id = await addProject({ scope: 'w', pages: () => [], createPage }, '~/code/mon-app/');
    expect(id).toBe('new');
    expect(createPage).toHaveBeenCalledWith('mon-app');
    expect(projectFor('w', 'new')).toEqual({ root: '~/code/mon-app' });
  });

  it('opens the page already linked to that folder', async () => {
    linkProject('w', 'p', '/Users/x/code/app');
    const createPage = vi.fn(async () => 'new');
    expect(await addProject({ scope: 'w', pages: () => [{ id: 'p', title: 'App' }], createPage }, '/Users/x/code/app/')).toBe('p');
    expect(createPage).not.toHaveBeenCalled();
  });

  it('refuses an empty path', async () => {
    await expect(addProject({ scope: 'w', pages: () => [], createPage: vi.fn() }, '  ')).rejects.toThrow('Indique le chemin du dossier.');
  });
});
