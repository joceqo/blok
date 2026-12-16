import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkProject, projectFor, projectPages, unlinkProject } from './project-links';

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

  it('ignores a damaged store instead of failing', () => {
    localStorage.setItem('blok:projects:v1', '{not json');
    expect(projectFor('local:default', 'page-1')).toBeUndefined();
  });
});
