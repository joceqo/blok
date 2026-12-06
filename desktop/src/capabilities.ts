import { createCapabilityPreferences, layerWithout, type CapabilityPreferences } from '../../src/shell/capabilities';
import { workspaceKey, type WorkspaceRef } from './workspace-registry';

const open = new Map<string, CapabilityPreferences>();

/**
 * Les capacités de cet espace, une seule fois.
 *
 * Les réglages et l'éditeur doivent tenir le même objet : deux instances
 * liraient bien le même stockage, mais l'éditeur ne serait prévenu de rien et
 * garderait ses blocs jusqu'au prochain chargement.
 *
 * Le plafond vient du build, lu une fois ici : un DMG construit sans une
 * fonctionnalité ne peut pas la voir rouvrir par un réglage.
 */
export function capabilitiesFor(ref: WorkspaceRef): CapabilityPreferences {
  const key = workspaceKey(ref);
  const existing = open.get(key);
  if (existing) return existing;
  const made = createCapabilityPreferences(key, {
    build: layerWithout(import.meta.env.VITE_BLOK_WITHOUT as string | undefined),
  });
  open.set(key, made);
  return made;
}
