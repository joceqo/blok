import { shellText } from './shell-i18n';

/** What the agent service reports about the subscription paying for it. */
export interface AgentUsage {
  usedPercent?: number;
  windowMinutes?: number;
  resetsAt?: number;
  planType?: string;
  allowed: boolean;
  credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: number | null };
  /** Several quotas at once, as Claude Code reports. */
  windows?: { name: string; usedPercent: number; resetsAt?: number }[];
  email?: string;
  workspaceName?: string;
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

/** `self_serve_business_prolite` → `Self serve business prolite`. */
function planLabel(planType: string): string {
  const words = planType.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The window a quota runs over, said the way a person would say it. */
function windowLabel(minutes: number | undefined): string {
  if (minutes === undefined) return shellText("Limite");
  if (minutes >= 10080) return shellText("Limite hebdomadaire");
  if (minutes >= 1440) return shellText("Limite quotidienne");
  return shellText("Limite sur {v0} h", { v0: String(Math.round(minutes / 60)) });
}

/** When the window starts over, as a moment rather than a countdown. */
function resetLabel(resetsAt: number, now: number): string {
  const when = new Date(resetsAt * 1000);
  if (when.getTime() <= now) return '';
  const sameWeek = when.getTime() - now < 6 * 24 * 3_600_000;
  return shellText("Remise à zéro {v0}", {
    v0: when.toLocaleString(undefined, sameWeek
      ? { weekday: 'short', hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  });
}

/**
 * One provider's quota, drawn. A percentage read as text says how much is
 * gone; a bar says it at a glance, which is the question actually being asked
 * — can I still work today.
 */
export function agentUsageCard(usage: AgentUsage, provider: string, now: number = Date.now()): HTMLElement {
  const card = document.createElement('div');
  card.setAttribute('data-agent-usage-card', '');
  if (!usage.allowed) card.setAttribute('data-agent-usage-spent', 'true');

  const head = document.createElement('div');
  head.setAttribute('data-agent-usage-head', '');
  const name = document.createElement('strong');
  name.textContent = provider;
  head.append(name);
  if (usage.email !== undefined) {
    const who = document.createElement('span');
    who.setAttribute('data-agent-usage-account', '');
    who.textContent = usage.email;
    head.append(who);
  }
  if (usage.planType !== undefined) {
    const plan = document.createElement('span');
    plan.setAttribute('data-agent-usage-plan', '');
    plan.textContent = planLabel(usage.planType);
    head.append(plan);
  }
  card.append(head);

  /** One quota: its name, its share, its bar, and when it comes back. */
  const drawWindow = (name: string, usedPercent: number, resetsAt?: number): void => {
    const row = document.createElement('div');
    row.setAttribute('data-agent-usage-row', '');
    const label = document.createElement('span');
    label.textContent = name;
    const share = document.createElement('span');
    share.setAttribute('data-agent-usage-share', '');
    share.textContent = shellText("{v0}% utilisé", { v0: String(Math.round(usedPercent)) });
    row.append(label, share);

    const track = document.createElement('div');
    track.setAttribute('data-agent-usage-track', '');
    const fill = document.createElement('div');
    fill.setAttribute('data-agent-usage-fill', '');
    // Clamped: a bar past its track reads as a broken widget, not as an
    // overspent plan, and a negative one would draw nothing at all.
    fill.style.width = `${Math.max(0, Math.min(100, Math.round(usedPercent)))}%`;
    track.append(fill);
    card.append(row, track);

    if (resetsAt !== undefined) {
      const when = resetLabel(resetsAt, now);
      if (when) {
        const foot = document.createElement('p');
        foot.setAttribute('data-agent-usage-foot', '');
        foot.textContent = when;
        card.append(foot);
      }
    }
  };

  // A plan may run several quotas at once; one of them running out is enough
  // to stop the work, so each gets its own bar rather than an average.
  if (usage.windows !== undefined && usage.windows.length > 0) {
    for (const window of usage.windows) drawWindow(window.name, window.usedPercent, window.resetsAt);
  } else if (typeof usage.usedPercent === 'number') {
    drawWindow(windowLabel(usage.windowMinutes), usage.usedPercent, usage.resetsAt);
  }

  if (!usage.allowed) {
    const spent = document.createElement('p');
    spent.setAttribute('data-agent-usage-foot', '');
    spent.textContent = shellText("Abonnement épuisé pour cette période.");
    card.append(spent);
  }

  return card;
}

/**
 * The shape of the cards, before their figures arrive. Reserving the room they
 * will take is what stops the settings jumping when the answer lands — and a
 * bar left at zero would read as "nothing spent" for as long as it took.
 */
export function agentUsageSkeleton(count: number): HTMLElement {
  const host = document.createElement('div');
  host.setAttribute('data-agent-usage-skeleton', '');
  host.setAttribute('aria-busy', 'true');
  for (let drawn = 0; drawn < count; drawn += 1) {
    const card = document.createElement('div');
    card.setAttribute('data-agent-usage-card', '');
    // Scenery: a screen reader is told it is loading, not made to read it.
    card.setAttribute('aria-hidden', 'true');
    const head = document.createElement('div');
    head.setAttribute('data-agent-usage-head', '');
    const name = document.createElement('span');
    name.setAttribute('data-agent-usage-ghost', 'name');
    const who = document.createElement('span');
    who.setAttribute('data-agent-usage-ghost', 'account');
    head.append(name, who);
    const track = document.createElement('div');
    track.setAttribute('data-agent-usage-track', '');
    card.append(head, track);
    host.append(card);
  }
  return host;
}
