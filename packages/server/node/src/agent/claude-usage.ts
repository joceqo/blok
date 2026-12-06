/** One quota window, as a card draws it. */
export interface AgentWindow {
  name: string;
  usedPercent: number;
  resetsAt?: number;
}

/**
 * The buckets Anthropic's OAuth usage endpoint answers with. Only the ones a
 * plan actually has come back filled; the rest are null, and a null bucket is
 * a window that does not exist — not one sitting at zero.
 */
const BUCKETS: readonly (readonly [string, string])[] = [
  ['five_hour', 'Limite sur 5 h'],
  ['seven_day', 'Limite hebdomadaire'],
  ['seven_day_opus', 'Limite hebdomadaire · Opus'],
  ['seven_day_sonnet', 'Limite hebdomadaire · Sonnet'],
  ['seven_day_fable', 'Limite hebdomadaire · Fable'],
  ['seven_day_haiku', 'Limite hebdomadaire · Haiku'],
];

/** Three spellings are in the wild for the same figure, and some are strings. */
function percentOf(bucket: Record<string, unknown>): number | undefined {
  for (const key of ['utilization', 'used_percentage', 'usedPercentage']) {
    const raw = bucket[key];
    const value = typeof raw === 'string' ? Number(raw) : raw;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

/** ISO text here, unlike Codex's Unix seconds. Unreadable means absent. */
function resetOf(bucket: Record<string, unknown>): number | undefined {
  for (const key of ['resets_at', 'reset_at', 'resetAt']) {
    const raw = bucket[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
    if (typeof raw === 'string') {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
    }
  }
  return undefined;
}

export function claudeWindows(payload: unknown): AgentWindow[] {
  if (payload === null || typeof payload !== 'object') return [];
  const buckets = payload as Record<string, unknown>;
  const windows: AgentWindow[] = [];
  for (const [key, name] of BUCKETS) {
    const bucket = buckets[key];
    if (bucket === null || bucket === undefined || typeof bucket !== 'object') continue;
    const usedPercent = percentOf(bucket as Record<string, unknown>);
    if (usedPercent === undefined) continue;
    const resetsAt = resetOf(bucket as Record<string, unknown>);
    windows.push({ name, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) });
  }
  return windows;
}
