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

/**
 * Remet l'espace a plat quand une capacite change.
 *
 * La barre laterale, les menus et la liste des blocs sont construits a
 * l'ouverture, a partir de ce que l'installation sait faire. Couper le
 * calendrier laissait donc son bouton en place jusqu'au prochain demarrage —
 * un reglage qui dit non et une interface qui dit oui.
 *
 * Tout reconstruire a la main demanderait a chaque surface de savoir se
 * defaire ; les relire d'un coup est plus sur, et cela n'arrive que lorsque
 * quelqu'un bascule un interrupteur.
 */
export function reloadOnCapabilityChange(ref: WorkspaceRef): () => void {
  const capabilities = capabilitiesFor(ref);
  let previous = JSON.stringify(capabilities.getSnapshot());
  return capabilities.subscribe(() => {
    const next = JSON.stringify(capabilities.getSnapshot());
    if (next === previous) return;
    previous = next;
    location.reload();
  });
}
