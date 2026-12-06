import { describe, expect, it } from 'vitest';
import {
  capabilities,
  capabilityRequires,
  capabilityLabels,
  resolveCapabilities,
  userCapabilities,
  wiredCapabilities,
  type Capability,
} from '@src/shell/capabilities';
import { capabilityTools } from '@src/shell/capability-tools';
import { BUILT_IN_BLOCK_STATICS } from '@src/shared/tool-descriptions/built-in-statics';

/**
 * Le registre des capacités est la seule liste qui dit ce qu'une installation
 * peut ne pas avoir. Il est lu par le build (ce qui est compilé), par l'admin
 * d'instance (ce qui est permis) et par le panneau de réglages (ce qui est
 * montré). Une entrée qui dérive de l'une de ces trois lectures donne une
 * fonctionnalité qu'on ne peut plus ni éteindre ni retrouver.
 */
describe('capability registry law', () => {
  // Sans libellé, la capacité existe mais aucun réglage ne peut la nommer :
  // elle devient un interrupteur fantôme que personne ne trouve.
  it('gives every capability a label and a help line', () => {
    for (const name of capabilities) {
      const entry = capabilityLabels[name];
      expect(entry, `${name} n'a pas d'entrée dans capabilityLabels`).toBeTruthy();
      expect(entry.label.trim(), `${name} n'a pas de libellé`).not.toBe('');
      expect(entry.help.trim(), `${name} n'a pas d'aide`).not.toBe('');
    }
  });

  it('labels nothing that is not a capability', () => {
    expect(Object.keys(capabilityLabels).sort()).toEqual([...capabilities].sort());
  });

  // Une dépendance mal orthographiée ne lèverait rien à l'exécution : elle
  // serait simplement ignorée, et la capacité resterait allumée sans son socle.
  it('only requires capabilities that exist', () => {
    for (const [name, required] of Object.entries(capabilityRequires)) {
      expect(capabilities, `${name} est inconnu`).toContain(name as Capability);
      for (const dependency of required ?? []) {
        expect(capabilities, `${name} dépend de ${dependency}, qui n'existe pas`).toContain(dependency);
      }
    }
  });

  it('never makes a capability require itself', () => {
    for (const [name, required] of Object.entries(capabilityRequires)) {
      expect(required ?? [], `${name} dépend de lui-même`).not.toContain(name as Capability);
    }
  });

  // Un cycle ferait boucler la résolution ou, pire, la ferait répondre selon
  // l'ordre de déclaration.
  it('has no requirement cycle', () => {
    const seen = new Map<Capability, 'visiting' | 'done'>();
    const walk = (name: Capability, trail: Capability[]): void => {
      if (seen.get(name) === 'done') return;
      expect(seen.get(name), `cycle de dépendances : ${[...trail, name].join(' → ')}`).not.toBe('visiting');
      seen.set(name, 'visiting');
      for (const dependency of capabilityRequires[name] ?? []) walk(dependency, [...trail, name]);
      seen.set(name, 'done');
    };
    for (const name of capabilities) walk(name, []);
  });

  // La résolution doit répondre pour toute la liste : une capacité oubliée
  // serait lue comme `undefined`, donc traitée comme éteinte par hasard.
  it('resolves every capability, and only those', () => {
    expect(Object.keys(resolveCapabilities({})).sort()).toEqual([...capabilities].sort());
  });

  // Le défaut décide de ce que voit quelqu'un qui n'a jamais ouvert les réglages.
  it('starts every capability on', () => {
    expect(Object.values(resolveCapabilities({})).every(Boolean)).toBe(true);
  });

  it('names each capability once', () => {
    expect(new Set(capabilities).size).toBe(capabilities.length);
  });

  // Un identifiant sert de clé de stockage et de nom de drapeau de build :
  // tout ce qui sort de kebab-case casse l'un ou l'autre en silence.
  it('keeps every identifier in kebab-case', () => {
    for (const name of capabilities) expect(name).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
  });

  // Un nom de tool mal orthographié ne lèverait rien : le filtre ne trouverait
  // simplement rien à retirer, et la capacité resterait sans effet.
  it('only claims tools that exist', () => {
    for (const [name, claimed] of Object.entries(capabilityTools)) {
      expect(capabilities, `${name} est inconnu`).toContain(name as Capability);
      for (const tool of claimed ?? []) {
        expect(Object.keys(BUILT_IN_BLOCK_STATICS), `${name} retire ${tool}, qui n'est pas un bloc connu`).toContain(tool);
      }
    }
  });

  it('never claims the same tool for two capabilities', () => {
    const claimed = Object.values(capabilityTools).flatMap((tools) => [...(tools ?? [])]);
    expect(new Set(claimed).size).toBe(claimed.length);
  });

  // Le bloc par défaut ne peut pas dépendre d'une capacité : le couper
  // laisserait l'éditeur sans rien pour écrire.
  it('never claims the paragraph', () => {
    const claimed = Object.values(capabilityTools).flatMap((tools) => [...(tools ?? [])]);
    expect(claimed).not.toContain('paragraph');
  });

  // Un interrupteur sans câblage derrière promettrait ce qu'aucun clic ne
  // tient : la personne coupe le calendrier, et le calendrier reste là.
  it('only calls wired what the registry knows', () => {
    for (const name of wiredCapabilities) expect(capabilities).toContain(name);
  });

  it('names each wired capability once', () => {
    expect(new Set(wiredCapabilities).size).toBe(wiredCapabilities.length);
  });

  // Une capacité qui retire des blocs agit forcément : elle doit être câblée,
  // sinon le registre retirerait des tools que nul réglage ne peut rendre.
  it('wires every capability that claims a tool', () => {
    for (const name of Object.keys(capabilityTools)) {
      expect(wiredCapabilities, `${name} retire des blocs sans être câblée`).toContain(name as Capability);
    }
  });

  // Ce qu'on peut cocher doit exister et agir : une case sans cablage derriere
  // promettrait ce qu'aucun clic ne tient.
  it('only lets a person set what is wired', () => {
    for (const name of userCapabilities) {
      expect(capabilities, `${name} est inconnu`).toContain(name);
      expect(wiredCapabilities, `${name} est reglable sans etre cablee`).toContain(name);
    }
  });

  // Les espaces locaux tiennent au DMG construit, pas a une case : l'offrir
  // laisserait croire qu'on se retire un mode de travail d'un clic.
  it('keeps build-only capabilities out of the preferences', () => {
    expect(userCapabilities).not.toContain('local-workspace');
  });

  it('names each settable capability once', () => {
    expect(new Set(userCapabilities).size).toBe(userCapabilities.length);
  });

  // Câbler une capacité sans câbler ce dont elle dépend laisserait un
  // interrupteur dont l'effet dépend d'un réglage qu'on ne peut pas atteindre.
  it('wires what a wired capability requires', () => {
    for (const name of wiredCapabilities) {
      for (const need of capabilityRequires[name] ?? []) {
        expect(wiredCapabilities, `${name} est câblée mais ${need}, dont elle dépend, ne l'est pas`).toContain(need);
      }
    }
  });
});
