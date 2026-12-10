import {describe, expect, it} from 'vitest';
import {calendarUrl, editorUrl} from './calendar-route';
import {libraryPageId, libraryPageUrl, librarySkillId, librarySkillUrl, libraryUrl, libraryView} from './library-route';

describe('workspace library links', () => {
  it('preserves the workspace and clears the previous page and its block anchor', () => {
    const from = new URL('https://blok.test/?workspace=atelier&page=a#heading');
    const library = libraryUrl(from, 'favorites');
    expect(library.href).toBe('https://blok.test/library/favorites?workspace=atelier');
    expect(libraryView(library)).toBe('favorites');
    expect(from.hash).toBe('#heading');
    expect(editorUrl(library).pathname).toBe('/');
    expect(calendarUrl(library).pathname).toBe('/calendar');
  });
  it('keeps the teamspace table under an open page and removes peek parameters on exit', () => {
    const link = new URL('https://blok.test/library/teamspaces?workspace=atelier&p=a&pm=s&pvs=140');
    expect(libraryView(link)).toBe('teamspaces');
    expect(libraryPageId(link)).toBe('a');
    expect(libraryPageUrl(link, null).href).toBe('https://blok.test/library/teamspaces?workspace=atelier');
    expect(libraryPageId(libraryPageUrl(link, 'b'))).toBe('b');
    expect(editorUrl(link).href).toBe('https://blok.test/?workspace=atelier');
    expect(calendarUrl(link).href).toBe('https://blok.test/calendar?workspace=atelier');
    expect(libraryUrl(link, 'favorites').href).toBe('https://blok.test/library/favorites?workspace=atelier');
  });
  it('resolves supported library tabs on reload and ignores other paths', () => {
    expect(libraryView(new URL('https://blok.test/library/shared/'))).toBe('shared');
    expect(libraryView(new URL('https://blok.test/library/anything'))).toBeUndefined();
  });
  it('links to an installed skill while keeping it distinct from a workspace page', () => {
    const from = new URL('https://blok.test/library/private?workspace=atelier&p=page&pm=s#block');
    const link = librarySkillUrl(from, 'documentation & édition');
    expect(link.href).toBe('https://blok.test/library/skills?workspace=atelier&p=documentation+%26+%C3%A9dition');
    expect(librarySkillId(new URL(link.href))).toBe('documentation & édition');
    expect(librarySkillId(from)).toBeNull();
    expect(libraryPageId(link)).toBeNull();
    expect(librarySkillUrl(link, null).href).toBe('https://blok.test/library/skills?workspace=atelier');
    expect(editorUrl(link).href).toBe('https://blok.test/?workspace=atelier');
  });
});
