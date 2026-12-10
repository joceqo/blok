import {shellLocale, shellText} from './shell-i18n';

export interface ActivityEntry { at: number; name?: string }
export interface PageActivity { created?: ActivityEntry; edited?: ActivityEntry }
export interface ActivityMetadata {
  createdAt: string | null;
  createdBy: string | null;
  editedAt: string | null;
  editedBy: string | null;
}
export interface ActivityVersion {
  sequence: number;
  savedAt: number | null;
  actors: string[];
  actorKinds?: {id: string; kind: 'person' | 'agent'}[];
}

// An agent is not a workspace member, so names never holds it. Its name is not lost though:
// defaultAgentActor builds the id as `agent:<principal>:<clientName>`, and safeClientName keeps
// the client name free of ":" — so the last segment is the name presence shows. Without this the
// panel said "Agent IA" while the top bar said "claude-code", for the same actor.
const agentName = (actor: string): string => {
  const name = actor.startsWith('agent:') ? actor.slice(actor.lastIndexOf(':') + 1) : '';

  return name === '' ? shellText('Agent IA') : name;
};

export function pageActivity(metadata: ActivityMetadata | null, versions: ActivityVersion[], names: Map<string, string>): PageActivity {
  function entry(date: string | null | undefined, actor?: string | null): ActivityEntry | undefined {
    const at = date ? Date.parse(date) : NaN;
    return Number.isFinite(at) ? {at, name: actor ? names.get(actor) : undefined} : undefined;
  }
  const created = entry(metadata?.createdAt, metadata?.createdBy);
  let edited = entry(metadata?.editedAt, metadata?.editedBy) ?? created;
  // The zero point is a journal baseline. Imports and restores can start a new lineage.
  for (const version of versions) {
    if (!version.sequence || !version.savedAt || (edited && edited.at > version.savedAt)) continue;
    const actor = version.actors.length === 1 ? version.actors[0] : undefined;
    const agent = actor && version.actorKinds?.some(person => person.id === actor && person.kind === 'agent');
    edited = {at: version.savedAt, name: actor ? names.get(actor) ?? (agent ? agentName(actor) : undefined) : undefined};
  }
  return {created, edited};
}

export function activityTime(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (!minutes) return shellText('À l’instant');
  const formatter = new Intl.RelativeTimeFormat(shellLocale(), {style:'short'});
  if (minutes < 60) return formatter.format(-minutes, 'minute');
  if (minutes < 1440) return formatter.format(-Math.floor(minutes / 60), 'hour');
  if (minutes < 10080) return formatter.format(-Math.floor(minutes / 1440), 'day');
  return new Date(at).toLocaleDateString(shellLocale(), {dateStyle:'medium'});
}
