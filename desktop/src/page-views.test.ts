import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { explicitPageView, initialView, rememberedView, rememberView } from './page-views';

const KEY = 'blok:page-views:v1';

describe('page views memory', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('remembers the last view per workspace and per page', () => {
    rememberView('local:default', 'page-1', 'atelier');
    rememberView('local:default', 'page-1', 'document');
    rememberView('local:default', 'page-2', 'whiteboard');
    expect(rememberedView('local:default', 'page-1')).toBe('document');
    expect(rememberedView('local:default', 'page-2')).toBe('whiteboard');
    expect(rememberedView('local:other', 'page-1')).toBeUndefined();
    expect(rememberedView('local:default', 'page-3')).toBeUndefined();
  });

  it('ignores a damaged or foreign store', () => {
    localStorage.setItem(KEY, '{pas du json');
    expect(rememberedView('local:default', 'page-1')).toBeUndefined();
    rememberView('local:default', 'page-1', 'atelier');
    expect(rememberedView('local:default', 'page-1')).toBe('atelier');
    localStorage.setItem(KEY, JSON.stringify({ 'local:default': { 'page-1': 'tableur' }, 'local:x': [] }));
    expect(rememberedView('local:default', 'page-1')).toBeUndefined();
    rememberView('local:x', 'page-1', 'whiteboard');
    expect(rememberedView('local:x', 'page-1')).toBe('whiteboard');
  });

  it('survives a storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => rememberView('local:default', 'page-1', 'atelier')).not.toThrow();
    expect(rememberedView('local:default', 'page-1')).toBeUndefined();
  });

  it('keeps only the most recent pages of a workspace', () => {
    for (let i = 0; i < 520; i++) rememberView('local:default', `page-${i}`, 'whiteboard');
    rememberView('local:default', 'page-0', 'atelier');
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Record<string, string>>;
    expect(Object.keys(stored['local:default']).length).toBeLessThanOrEqual(500);
    expect(rememberedView('local:default', 'page-0')).toBe('atelier');
    expect(rememberedView('local:default', 'page-519')).toBe('whiteboard');
    expect(rememberedView('local:default', 'page-1')).toBeUndefined();
  });
});

describe('explicitPageView', () => {
  it('reads only a single known view from the URL', () => {
    expect(explicitPageView(new URL('http://x/?page=a&view=atelier'))).toBe('atelier');
    expect(explicitPageView(new URL('http://x/?page=a&view=whiteboard'))).toBe('whiteboard');
    expect(explicitPageView(new URL('http://x/?page=a'))).toBeUndefined();
    expect(explicitPageView(new URL('http://x/?page=a&view=nope'))).toBeUndefined();
    expect(explicitPageView(new URL('http://x/?page=a&view=atelier&view=whiteboard'))).toBeUndefined();
  });
});

describe('initialView', () => {
  it('lets an explicit view win', () => {
    expect(initialView({ explicit: 'whiteboard', remembered: 'atelier', isProject: true })).toBe('whiteboard');
  });

  it('reopens the remembered view, Document by default', () => {
    expect(initialView({ remembered: 'whiteboard', isProject: false })).toBe('whiteboard');
    expect(initialView({ remembered: 'document', isProject: true })).toBe('document');
    expect(initialView({ isProject: true })).toBe('document');
    expect(initialView({ isProject: false })).toBe('document');
  });

  it('opens a project row in its remembered view, else in the Atelier', () => {
    expect(initialView({ isProject: true, fallback: 'atelier' })).toBe('atelier');
    expect(initialView({ remembered: 'document', isProject: true, fallback: 'atelier' })).toBe('document');
    expect(initialView({ remembered: 'whiteboard', isProject: true, fallback: 'atelier' })).toBe('whiteboard');
  });

  it('falls back to Document when a remembered Atelier has no project any more', () => {
    expect(initialView({ remembered: 'atelier', isProject: true })).toBe('atelier');
    expect(initialView({ remembered: 'atelier', isProject: false })).toBe('document');
    expect(initialView({ explicit: 'atelier', isProject: false })).toBe('atelier');
  });
});
