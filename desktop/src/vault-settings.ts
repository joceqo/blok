/**
 * Ce que le panneau des réglages a besoin de savoir d'un coffre, sans rien
 * afficher lui-même : une adresse se juge et un rapport se raconte, et les
 * deux se vérifient sans monter d'interface.
 */

export interface SyncReport {
  pulled: number;
  pushed: number;
  merged: boolean;
}

/** La raison de refuser une adresse, ou `null` si elle convient. */
export function validateRemoteUrl(url: string): string | null {
  const value = url.trim();
  if (!value) return 'Indiquez l’adresse du dépôt.';
  // La forme que GitHub propose en premier, et qu'on colle sans y penser.
  if (/^[^\s/]+@[^\s/]+:/.test(value)) return 'Seules les adresses https sont acceptées, pas ssh.';
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return 'Cette adresse ne ressemble pas à un dépôt git.';
  }
  // Le jeton vit au trousseau : dans l'adresse, il irait en clair dans
  // .git/config et repartirait avec toute copie du dossier.
  if (parsed.username || parsed.password) return 'Mettez le jeton dans son champ, pas dans l’adresse.';
  // ssh demanderait une clé et un agent ; le coffre s'authentifie par jeton.
  if (parsed.protocol !== 'https:') return 'Seules les adresses https sont acceptées.';
  if (!parsed.hostname.includes('.')) return 'Cette adresse ne ressemble pas à un dépôt git.';
  return null;
}

/** Ce qu'une synchronisation a fait, dit simplement. */
export function describeSync(report: SyncReport): string {
  if (report.merged) return 'Travaux fusionnés, puis envoyés.';
  if (report.pushed > 0 && report.pulled > 0) return 'Modifications reçues, puis envoyées.';
  if (report.pushed > 0) return 'Modifications envoyées.';
  if (report.pulled > 0) return 'Modifications reçues.';
  return 'Le coffre est à jour.';
}
