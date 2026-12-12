import { beforeEach, describe, expect, it } from 'vitest';
import {
  capabilities,
  createCapabilityPreferences,
  layerWithout,
  resolveCapabilities,
  type Capability,
} from '@src/shell/capabilities';

const on = (list: readonly Capability[]) => Object.fromEntries(list.map((name) => [name, true]));
const off = (list: readonly Capability[]) => Object.fromEntries(list.map((name) => [name, false]));

beforeEach(() => localStorage.clear());

describe('resolveCapabilities', () => {
  // Une installation qui ne dit rien a tout. Sans cela, poser le registre
  // éteindrait des fonctionnalités chez des gens qui n'ont rien demandé.
  it('leaves every capability on when no layer has an opinion', () => {
    const state = resolveCapabilities({});
    for (const name of capabilities) expect(state[name]).toBe(true);
  });

  // Le DMG a le dernier mot : ce qui n'est pas compilé ne peut pas être rallumé
  // par un réglage, sinon l'app proposerait une fonctionnalité absente du binaire.
  it('keeps a capability off when the build refused it, whatever the others want', () => {
    const state = resolveCapabilities({
      build: { calendar: false },
      workspace: { calendar: true },
      user: { calendar: true },
    });
    expect(state.calendar).toBe(false);
  });

  // L'admin décide pour toute l'espace : un membre ne se redonne pas un droit.
  it('keeps a capability off when the workspace refused it, even if the user wants it', () => {
    const state = resolveCapabilities({ workspace: { quiz: false }, user: { quiz: true } });
    expect(state.quiz).toBe(false);
  });

  // La couche du bas sert à cacher ce qu'on ne veut pas voir, pas à ouvrir un droit.
  it('lets the user switch off what the build and the workspace allow', () => {
    expect(resolveCapabilities({ user: { quiz: false } }).quiz).toBe(false);
  });

  // L'historique git ne vaut que sur un espace local : laisser « git sans local »
  // afficherait un historique qui ne peut rien versionner.
  it('switches off a capability whose requirement is off', () => {
    const state = resolveCapabilities({ workspace: { 'local-workspace': false } });
    expect(state['local-workspace']).toBe(false);
    expect(state['git-vault']).toBe(false);
  });

  // La dépendance se propage d'où qu'elle vienne, y compris du choix personnel.
  it('propagates a requirement refused by the user', () => {
    expect(resolveCapabilities({ user: { 'local-workspace': false } })['git-vault']).toBe(false);
  });

  // Couper une fonctionnalité ne doit pas en emporter d'autres au passage.
  it('leaves unrelated capabilities alone', () => {
    const state = resolveCapabilities({ build: off(['calendar']) });
    expect(state.calendar).toBe(false);
    expect(state.quiz).toBe(true);
  });

  it('accepts every capability named at once', () => {
    expect(resolveCapabilities({ build: on(capabilities) })).toEqual(on(capabilities));
    expect(resolveCapabilities({ build: off(capabilities) })).toEqual(off(capabilities));
  });
});

describe('layerWithout', () => {
  // C'est ainsi qu'un DMG se construit sans une fonctionnalité : une variable
  // d'environnement au build, lue une fois, jamais rouverte ensuite.
  it('switches off every capability it names', () => {
    expect(layerWithout('calendar,quiz')).toEqual({ calendar: false, quiz: false });
  });

  it('reads nothing as no opinion at all', () => {
    expect(layerWithout(undefined)).toEqual({});
    expect(layerWithout('')).toEqual({});
    expect(layerWithout('   ')).toEqual({});
  });

  it('forgives spaces and empty entries around the commas', () => {
    expect(layerWithout(' calendar , , quiz ')).toEqual({ calendar: false, quiz: false });
  });

  // Une capacité retirée du registre laisserait son nom dans le script de build
  // de quelqu'un : l'ignorer vaut mieux que faire échouer le build.
  it('ignores a name that is not a capability', () => {
    expect(layerWithout('calendar,licorne')).toEqual({ calendar: false });
  });

  // Le nom vient d'un script de build, pas d'une saisie : il est écrit tel quel.
  it('does not accept a capability spelled in another case', () => {
    expect(layerWithout('Calendar')).toEqual({});
  });

  it('never switches anything on', () => {
    expect(Object.values(layerWithout(capabilities.join(','))).some(Boolean)).toBe(false);
  });
});

describe('createCapabilityPreferences', () => {
  it('starts with everything the build and the workspace allow', () => {
    const prefs = createCapabilityPreferences('space-1', { workspace: { calendar: false } });
    expect(prefs.getSnapshot().quiz).toBe(true);
    expect(prefs.getSnapshot().calendar).toBe(false);
  });

  // Le choix survit à la fermeture de la fenêtre, comme celui de la barre latérale.
  it('remembers a choice across instances', () => {
    createCapabilityPreferences('space-1', {}).set('quiz', false);
    expect(createCapabilityPreferences('space-1', {}).getSnapshot().quiz).toBe(false);
  });

  // Deux espaces sur la même machine ne partagent pas leurs réglages.
  it('keeps each workspace choice to itself', () => {
    createCapabilityPreferences('space-1', {}).set('quiz', false);
    expect(createCapabilityPreferences('space-2', {}).getSnapshot().quiz).toBe(true);
  });

  // Un réglage personnel ne rouvre jamais ce que l'admin a fermé, même s'il
  // traîne dans le stockage d'avant la décision de l'admin.
  it('never lets a stored choice reopen what the workspace refused', () => {
    createCapabilityPreferences('space-1', {}).set('calendar', true);
    const prefs = createCapabilityPreferences('space-1', { workspace: { calendar: false } });
    expect(prefs.getSnapshot().calendar).toBe(false);
  });

  // Un stockage illisible ou indisponible laisse l'app utilisable.
  it('falls back to the defaults when the stored value is unreadable', () => {
    localStorage.setItem('blok:capabilities:space-1', 'not json');
    expect(createCapabilityPreferences('space-1', {}).getSnapshot().quiz).toBe(true);
  });

  // Sans clé, rien n'est écrit : un espace sans identité ne pollue pas le stockage.
  it('works without a preference key and writes nothing', () => {
    const prefs = createCapabilityPreferences(undefined, {});
    prefs.set('quiz', false);
    expect(prefs.getSnapshot().quiz).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  // Le plafond dit ce qui reste réglable. Une capacité que le build a laissée
  // dehors n'a pas d'interrupteur : il n'y aurait rien à rallumer.
  it('reports a ceiling that ignores the personal choice', () => {
    const prefs = createCapabilityPreferences('space-1', { build: { calendar: false } });
    prefs.set('quiz', false);
    expect(prefs.ceiling.calendar).toBe(false);
    expect(prefs.ceiling.quiz).toBe(true);
  });

  it('lowers the ceiling for a capability whose requirement the build dropped', () => {
    const prefs = createCapabilityPreferences('space-1', { build: { 'local-workspace': false } });
    expect(prefs.ceiling['git-vault']).toBe(false);
  });

  it('tells subscribers when a capability changed', () => {
    const prefs = createCapabilityPreferences('space-1', {});
    let calls = 0;
    const stop = prefs.subscribe(() => { calls += 1; });
    prefs.set('quiz', false);
    expect(calls).toBe(1);
    stop();
    prefs.set('quiz', true);
    expect(calls).toBe(1);
  });

  // getSnapshot alimente useSyncExternalStore : deux lectures sans changement
  // doivent rendre le même objet, sinon React boucle sur un rendu infini.
  it('returns a stable snapshot between changes', () => {
    const prefs = createCapabilityPreferences('space-1', {});
    expect(prefs.getSnapshot()).toBe(prefs.getSnapshot());
    const before = prefs.getSnapshot();
    prefs.set('quiz', false);
    expect(prefs.getSnapshot()).not.toBe(before);
  });
});

describe('opt-in features', () => {
  it('lets a person switch off private pages and the pages of a day', async () => {
    const { userCapabilities, wiredCapabilities } = await import('@src/shell/capabilities');

    for (const name of ['private-pages', 'day-pages'] as const) {
      expect(wiredCapabilities).toContain(name);
      expect(userCapabilities).toContain(name);
    }
  });

  it('gives agent requests on private pages a switch of their own, on top of private pages', async () => {
    const { resolveCapabilities, userCapabilities, wiredCapabilities } = await import('@src/shell/capabilities');

    expect(wiredCapabilities).toContain('private-pages-agent');
    expect(userCapabilities).toContain('private-pages-agent');
    expect(resolveCapabilities({ user: { 'private-pages-agent': false } })).toMatchObject({ 'private-pages': true, 'private-pages-agent': false });
    // Sans pages privées, un agent n'a rien à demander.
    expect(resolveCapabilities({ user: { 'private-pages': false } })['private-pages-agent']).toBe(false);
  });
});
