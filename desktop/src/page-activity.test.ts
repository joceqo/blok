import { describe, expect, it } from 'vitest';

import { pageActivity } from './page-activity';

/**
 * An agent's name reaches presence but not this panel: the top bar says
 * "claude-code" while the activity list said "Agent IA" for the same actor.
 * The name is not missing — it is the last segment of the actor id, which
 * `defaultAgentActor` builds as `agent:<principal>:<clientName>`.
 */
describe('activité de la page', () => {
  const version = (actorId: string) => [{
    sequence: 1, savedAt: 1_700_000_000_000, actors: [actorId],
    actorKinds: [{ id: actorId, kind: 'agent' as const }],
  }];

  it('nomme un agent comme la présence le nomme, en lisant son identifiant', () => {
    const { edited } = pageActivity(null, version('agent:mcp:a1b2c3:claude-code'), new Map());

    expect(edited?.name).toBe('claude-code');
  });

  it('garde le libellé générique quand l’identifiant ne porte pas de nom', () => {
    // A host may supply its own actor id. Nothing to read there, so the panel
    // still says something rather than nothing.
    const { edited } = pageActivity(null, version('opaque-actor'), new Map());

    expect(edited?.name).toBe('Agent IA');
  });

  it('préfère le nom connu de l’espace quand l’acteur en a un', () => {
    const { edited } = pageActivity(null, version('agent:mcp:a1b2c3:claude-code'),
      new Map([['agent:mcp:a1b2c3:claude-code', 'Assistant de Jocelin']]));

    expect(edited?.name).toBe('Assistant de Jocelin');
  });
});
