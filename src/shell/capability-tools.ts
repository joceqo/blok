import type { Capability, CapabilityState } from './capabilities';

/**
 * Les blocs qu'une capacité apporte.
 *
 * Une capacité coupée retire ses blocs du registre, et c'est tout : la toolbox
 * liste ce qui est enregistré, donc ils cessent d'être proposés sans qu'aucun
 * code d'affichage ait à les connaître. Les blocs déjà écrits dans une page ne
 * sont pas perdus pour autant — le tool `stub` de core les tient et rend leur
 * contenu intact à la sauvegarde.
 *
 * Toutes les capacités n'apportent pas de bloc : le calendrier est une app,
 * l'espace local un mode. Elles n'ont rien à faire ici.
 */
export const capabilityTools: Partial<Record<Capability, readonly string[]>> = {
  quiz: ['quiz', 'quiz-question'],
};

/** La liste de tools d'où sont retirés les blocs des capacités coupées. */
export function toolsFor<T>(tools: Readonly<Record<string, T>>, state: CapabilityState): Record<string, T> {
  const removed = new Set(
    Object.entries(capabilityTools)
      .filter(([name]) => !state[name as Capability])
      .flatMap(([, claimed]) => [...(claimed ?? [])]),
  );
  if (removed.size === 0) return { ...tools };
  return Object.fromEntries(Object.entries(tools).filter(([name]) => !removed.has(name)));
}
