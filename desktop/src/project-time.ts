import { shellText } from './shell-i18n';

export const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/** « il y a 5 min » pour un instant en secondes Unix. */
export function ago(seconds: number): string {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60));
  if (minutes < 1) return shellText("à l'instant");
  if (minutes < 60) return `${shellText('il y a')} ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${shellText('il y a')} ${hours} h`;
  return `${shellText('il y a')} ${plural(Math.round(hours / 24), shellText('jour'), shellText('jours'))}`;
}
