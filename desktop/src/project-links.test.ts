import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkProject, projectFor, projectPages, resolveProjectLink, restoreProjectLinks, unlinkProject } from './project-links';

describe('project links', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('remembers which folder a page opens, per workspace', () => {
    linkProject('local:default', 'page-1', '~/Blok/projets/assistant');
    expect(projectFor('local:default', 'page-1')).toEqual({ root: '~/Blok/projets/assistant' });
    expect(projectFor('local:other', 'page-1')).toBeUndefined();
    expect(projectPages('local:default')).toEqual(['page-1']);
  });

  it('trims the path and refuses an empty one', () => {
    expect(() => linkProject('local:default', 'page-1', '   ')).toThrow('Indique le chemin du dossier.');
    linkProject('local:default', 'page-1', '  /Users/me/code/app  ');
    expect(projectFor('local:default', 'page-1')?.root).toBe('/Users/me/code/app');
  });

  it('forgets a link and tells open views', () => {
    const heard = vi.fn();
    window.addEventListener('blok:projects-changed', heard);
    linkProject('local:default', 'page-1', '/Users/me/code/app');
    unlinkProject('local:default', 'page-1');
    window.removeEventListener('blok:projects-changed', heard);
    expect(projectFor('local:default', 'page-1')).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('mirrors the links to the Mac so the MCP relay can find a page folder', async () => {
    const invoke = vi.fn(async () => true);
    Reflect.set(window, '__TAURI_INTERNALS__', { invoke });
    try {
      linkProject('local:default', 'page-1', '/Users/me/code/app');
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('project_links_save', {
        json: JSON.stringify({ 'local:default': { 'page-1': { root: '/Users/me/code/app' } } }),
      }));
    } finally {
      Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    }
  });

  it('ignores a damaged store instead of failing', () => {
    localStorage.setItem('blok:projects:v1', '{not json');
    expect(projectFor('local:default', 'page-1')).toBeUndefined();
  });
  it('restores the links saved on the Mac without overriding the ones kept here', () => {
    linkProject('local:default', 'page-1', '/mine');
    const restored = restoreProjectLinks(JSON.stringify({
      'local:default': { 'page-1': { root: '/theirs' }, 'page-2': { root: '/two' }, bad: { root: 3 } },
      'remote:x': { p: { root: '/p' } },
      broken: [],
    }));
    expect(restored).toBe(2);
    expect(projectFor('local:default', 'page-1')).toEqual({ root: '/mine' });
    expect(projectFor('local:default', 'page-2')).toEqual({ root: '/two' });
    expect(projectFor('local:default', 'bad')).toBeUndefined();
    expect(projectFor('remote:x', 'p')).toEqual({ root: '/p' });
    expect(restoreProjectLinks('{not json')).toBe(0);
    expect(restoreProjectLinks(JSON.stringify({ 'local:default': { 'page-2': { root: '/two' } } }))).toBe(0);
  });
});

describe('resolveProjectLink', () => {
  const links = { assistant: { root: '~/Blok/projets/assistant' }, outil: { root: '~/code/outil' } };
  const parents: Record<string, string | null> = {
    assistant: null, guide: 'assistant', etape: 'guide', outil: 'guide', notes: null,
  };
  const parentOf = (id: string) => parents[id] ?? null;

  it('uses the page own link first', () => {
    expect(resolveProjectLink('assistant', parentOf, links)).toEqual({ link: links.assistant, ownerId: 'assistant' });
  });

  it('inherits the link of the nearest linked ancestor, across levels', () => {
    expect(resolveProjectLink('guide', parentOf, links)).toEqual({ link: links.assistant, ownerId: 'assistant' });
    expect(resolveProjectLink('etape', parentOf, links)).toEqual({ link: links.assistant, ownerId: 'assistant' });
  });

  it('lets a sub-page own link win over its parent', () => {
    expect(resolveProjectLink('outil', parentOf, links)).toEqual({ link: links.outil, ownerId: 'outil' });
  });

  it('finds nothing for a page outside any project', () => {
    expect(resolveProjectLink('notes', parentOf, links)).toBeUndefined();
    expect(resolveProjectLink('inconnue', parentOf, links)).toBeUndefined();
  });

  it('stops on a cycle in the hierarchy', () => {
    const loop: Record<string, string> = { a: 'b', b: 'c', c: 'a' };
    expect(resolveProjectLink('a', (id) => loop[id] ?? null, {})).toBeUndefined();
  });
});
