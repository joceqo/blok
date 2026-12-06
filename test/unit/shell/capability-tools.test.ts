import { describe, expect, it } from 'vitest';
import { capabilityTools, toolsFor } from '../../../src/shell/capability-tools';
import { capabilities, resolveCapabilities, type CapabilityState } from '../../../src/shell/capabilities';

const tools = { paragraph: 1, quiz: 2, 'quiz-question': 3, code: 4 };
const state = (over: Partial<CapabilityState> = {}): CapabilityState =>
  ({ ...resolveCapabilities({}), ...over });

describe('toolsFor', () => {
  it('keeps every tool when nothing is switched off', () => {
    expect(toolsFor(tools, state())).toEqual(tools);
  });

  // Un tool retiré du registre n'apparaît plus dans la toolbox : c'est ainsi
  // qu'une capacité coupée cesse d'être proposée, sans code d'affichage dédié.
  it('drops the tools a switched-off capability brought', () => {
    expect(toolsFor(tools, state({ quiz: false }))).toEqual({ paragraph: 1, code: 4 });
  });

  it('leaves the other tools untouched', () => {
    const kept = toolsFor(tools, state({ quiz: false }));
    expect(kept.paragraph).toBe(1);
    expect(kept.code).toBe(4);
  });

  // Toutes les capacités n'apportent pas de bloc : le calendrier est une app,
  // l'espace local un mode. Couper celles-là ne retire aucun tool.
  it('changes nothing for a capability that brings no tool', () => {
    expect(toolsFor(tools, state({ calendar: false }))).toEqual(tools);
  });

  // L'appelant garde sa liste : `desktopTools` est partagé entre l'éditeur et
  // les pages de lignes de base de données.
  it('never mutates the list it was given', () => {
    const original = { ...tools };
    toolsFor(tools, state({ quiz: false }));
    expect(tools).toEqual(original);
  });

  it('survives a list that holds none of the capability tools', () => {
    expect(toolsFor({ paragraph: 1 }, state({ quiz: false }))).toEqual({ paragraph: 1 });
  });

  // Couper tout ne doit pas vider une liste de ce qu'aucune capacité ne porte.
  it('keeps what no capability claims, even with everything off', () => {
    const everythingOff = Object.fromEntries(capabilities.map((name) => [name, false])) as CapabilityState;
    expect(toolsFor(tools, everythingOff).paragraph).toBe(1);
  });
});

describe('capabilityTools', () => {
  it('maps the quiz capability onto both of its blocks', () => {
    expect(capabilityTools.quiz).toEqual(['quiz', 'quiz-question']);
  });
});
