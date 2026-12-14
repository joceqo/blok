import { describe, expect, it } from 'vitest';
import { calendarUrl, editorUrl, isCalendarUrl, routeFor } from './calendar-route';

const url = (href: string) => new URL(href, 'https://blok.test');

describe('isCalendarUrl', () => {
  it('recognises the calendar path, with or without its slash', () => {
    expect(isCalendarUrl(url('/calendar'))).toBe(true);
    expect(isCalendarUrl(url('/calendar/'))).toBe(true);
  });

  // D'anciens builds écrivaient la route en requête, et des onglets enregistrés
  // la portent encore.
  it('still recognises the older query route', () => {
    expect(isCalendarUrl(url('/?view=calendar'))).toBe(true);
  });

  it('leaves an ordinary page alone', () => {
    expect(isCalendarUrl(url('/?page=abc'))).toBe(false);
  });
});

describe('routeFor', () => {
  it('opens the calendar where the calendar is there', () => {
    expect(routeFor(url('/calendar'), true).pathname).toBe('/calendar');
  });

  // Un onglet enregistré sur le calendrier survit à un DMG construit sans lui,
  // ou à quelqu'un qui vient de le couper. Sans cela, il ouvrirait une vue que
  // rien ne peut charger.
  it('falls back to the editor when the calendar is not there', () => {
    expect(isCalendarUrl(routeFor(url('/calendar'), false))).toBe(false);
  });

  it('falls back from the older query route too', () => {
    expect(isCalendarUrl(routeFor(url('/?view=calendar'), false))).toBe(false);
  });

  // Couper le calendrier ne doit pas renvoyer qui que ce soit à l'accueil
  // depuis la page qu'il lisait.
  it('leaves any other page exactly where it was', () => {
    const page = url('/?page=abc');
    expect(routeFor(page, false).href).toBe(page.href);
    expect(routeFor(page, true).href).toBe(page.href);
  });

  // Une page ouverte sur une de ses vues la garde. Repasser par `editorUrl`
  // ici effacerait `view`, et couper le calendrier renverrait une base de
  // données de son tableau vers sa table sans que personne l'ait demandé.
  it('keeps the view a page was open on', () => {
    const board = url('/?page=abc&view=board');
    expect(routeFor(board, false).searchParams.get('view')).toBe('board');
    expect(routeFor(board, false).href).toBe(board.href);
  });

  it('never hands back the url it was given', () => {
    const page = url('/calendar');
    expect(routeFor(page, false)).not.toBe(page);
  });
});

describe('calendarUrl and editorUrl', () => {
  it('drops the page and view it came from', () => {
    const made = calendarUrl(url('/?page=abc&view=board'));
    expect(made.pathname).toBe('/calendar');
    expect(made.searchParams.get('page')).toBeNull();
    expect(made.searchParams.get('view')).toBeNull();
  });

  it('comes back out of the calendar', () => {
    expect(isCalendarUrl(editorUrl(url('/calendar')))).toBe(false);
  });
});
