import { shellText } from './shell-i18n';

/** What the agent service reports about the subscription paying for it. */
export interface AgentUsage {
  usedPercent?: number;
  windowMinutes?: number;
  resetsAt?: number;
  planType?: string;
  allowed: boolean;
  credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: number | null };
}

/**
 * One line a user can act on. A percentage alone does not say whether to wait,
 * and a plan that refuses outright will not come back on its own — so the two
 * cases read differently.
 */
export function describeAgentUsage(usage: AgentUsage, now: number = Date.now()): string {
  if (!usage.allowed) return shellText("Abonnement épuisé pour cette période.");
  if (typeof usage.usedPercent !== 'number') return shellText("Usage inconnu.");

  const hours = typeof usage.resetsAt === 'number'
    ? Math.round((usage.resetsAt * 1000 - now) / 3_600_000) : undefined;
  // A reset already behind us says nothing useful, and a negative delay would
  // read as time owed.
  if (hours === undefined || hours <= 0) {
    return shellText("{v0}% de l’abonnement utilisé.", { v0: String(usage.usedPercent) });
  }
  return hours < 48
    ? shellText("{v0}% utilisé · remise à zéro dans {v1} h", { v0: String(usage.usedPercent), v1: String(hours) })
    : shellText("{v0}% utilisé · remise à zéro dans {v1} j", { v0: String(usage.usedPercent), v1: String(Math.round(hours / 24)) });
}
