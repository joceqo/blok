const KEY = 'blok:private-agent-minutes';
const DEFAULT = 15;

/** Les durées proposées pour une session d'agent, en minutes. */
export const AGENT_SESSION_CHOICES = [5, 15, 30, 60, 120, 240] as const;

const listeners = new Set<() => void>();

/**
 * Combien de minutes une approbation avec Touch ID ouvre toutes les pages privées à un agent.
 * Réglé sur ce Mac ; le serveur le reçoit quand l'app se connecte.
 */
export const agentSessionMinutes = {
  get(): number {
    try {
      const stored = Number(localStorage.getItem(KEY));
      return AGENT_SESSION_CHOICES.some((choice) => choice === stored) ? stored : DEFAULT;
    } catch {
      return DEFAULT;
    }
  },
  set(minutes: number): void {
    try { localStorage.setItem(KEY, String(minutes)); } catch { /* Sans stockage, la durée par défaut reste. */ }
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
