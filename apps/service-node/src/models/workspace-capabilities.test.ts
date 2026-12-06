import { describe, expect, it } from 'vitest';
import { parseWorkspaceCapabilities } from './workspace-capabilities.ts';

describe('parseWorkspaceCapabilities', () => {
  it('keeps the switches an admin sent', () => {
    expect(parseWorkspaceCapabilities({ calendar: false, quiz: true })).toEqual({
      calendar: false,
      quiz: true,
    });
  });

  it('reads an empty object as no opinion at all', () => {
    expect(parseWorkspaceCapabilities({})).toEqual({});
  });

  // Le serveur ne connaît pas la liste des capacités, et ne doit pas la
  // connaître : elle vit dans le registre du client. Il range des paires
  // nom/booléen, pour qu'ajouter une capacité ne demande aucun déploiement.
  it('keeps a name it has never heard of', () => {
    expect(parseWorkspaceCapabilities({ 'not-invented-yet': false })).toEqual({
      'not-invented-yet': false,
    });
  });

  // Tout ce qui n'est pas un booléen viendrait d'un client cassé ou d'un
  // bidouillage : le ranger ferait un état que personne ne sait relire.
  it('refuses anything that is not a boolean', () => {
    expect(parseWorkspaceCapabilities({ calendar: 'false' })).toBeNull();
    expect(parseWorkspaceCapabilities({ calendar: 1 })).toBeNull();
    expect(parseWorkspaceCapabilities({ calendar: null })).toBeNull();
  });

  it('refuses anything that is not an object', () => {
    for (const input of [null, 'calendar', 42, true, [], [{ calendar: false }]]) {
      expect(parseWorkspaceCapabilities(input)).toBeNull();
    }
  });

  // Une clé vide ou démesurée ne vient pas d'un registre : elle gonflerait la
  // ligne sans jamais correspondre à quoi que ce soit.
  it('refuses a key that could not be a capability', () => {
    expect(parseWorkspaceCapabilities({ '': false })).toBeNull();
    expect(parseWorkspaceCapabilities({ ['x'.repeat(65)]: false })).toBeNull();
    expect(parseWorkspaceCapabilities({ 'Calendar!': false })).toBeNull();
  });

  // Un admin ne règle pas cinquante fonctionnalités : au-delà, c'est un client
  // qui déraille, et la ligne n'a pas à grandir sans fin.
  it('refuses more switches than a registry could hold', () => {
    const many = Object.fromEntries(
      Array.from({ length: 65 }, (_, index) => [`cap-${index}`, false]),
    );
    expect(parseWorkspaceCapabilities(many)).toBeNull();
  });

  it('never hands back the object it was given', () => {
    const sent = { calendar: false };
    expect(parseWorkspaceCapabilities(sent)).not.toBe(sent);
  });
});
