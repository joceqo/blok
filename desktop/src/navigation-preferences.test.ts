import { beforeEach, expect, it } from 'vitest';
import { isOwnBlockChange, navigationFavorites, navigationRecents } from './navigation-preferences';
import type { RemoteWorkspace } from './workspace-registry';
const ref: RemoteWorkspace = { kind: 'remote', id: 'one', name: 'Équipe', server: 'https://blok.example.com', accountId: 'alice', workspaceId: 'team' };
beforeEach(() => localStorage.clear());
it('retains undated history and records new visits in the current workspace', () => {
  const history = navigationRecents(ref);
  history.save(['old']);
  expect(history.ids).toEqual(['old']);
  expect(history.visitedAt('old')).toBeUndefined();
  history.visit('old');
  expect(navigationRecents(ref).visitedAt('old')).toBe(history.visitedAt('old'));
  expect(navigationRecents({...ref, accountId: 'other'}).visitedAt('old')).toBeUndefined();
});
it('persists recent order for this account and workspace only', () => {
  navigationRecents(ref).save(['b', 'a']);
  expect(navigationRecents(ref).ids).toEqual(['b', 'a']);
  expect(navigationRecents({ ...ref, accountId: 'bob' }).ids).toEqual([]);
  expect(navigationRecents({ ...ref, workspaceId: 'another' }).ids).toEqual([]);
});
it('retains personal favorites after reloading without leaking to another account or workspace', () => {
  navigationFavorites(ref).set('wiki', true);
  expect(navigationFavorites(ref).has('wiki')).toBe(true);
  expect(navigationFavorites({ ...ref, accountId: 'bob' }).has('wiki')).toBe(false);
  expect(navigationFavorites({ ...ref, workspaceId: 'another' }).has('wiki')).toBe(false);
  navigationFavorites(ref).set('wiki', false);
  expect(navigationFavorites(ref).has('wiki')).toBe(false);
});
it('counts only this tab’s own block changes as an edit, never a peer’s or another tab’s replayed on open', () => {
  expect(isOwnBlockChange({ detail: { origin: 'remote' } })).toBe(false);
  expect(isOwnBlockChange([{ detail: { origin: 'remote' } }, { detail: { origin: 'tab' } }])).toBe(false);
  expect(isOwnBlockChange({ detail: { origin: 'local' } })).toBe(true);
  expect(isOwnBlockChange([{ detail: { origin: 'remote' } }, { detail: { origin: 'local' } }])).toBe(true);
  expect(isOwnBlockChange({ detail: {} })).toBe(true);
});
