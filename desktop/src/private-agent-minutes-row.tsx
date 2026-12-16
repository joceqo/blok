import { useSyncExternalStore } from 'react';
import { Choice } from './components';
import { shellText } from './shell-i18n';
import { AGENT_SESSION_CHOICES, agentSessionMinutes } from './private-agent-minutes';

const label = (minutes: number): string => minutes < 60 ? minutes + ' min' : minutes / 60 + ' h';
const options = AGENT_SESSION_CHOICES.map((minutes) => ({ value: String(minutes), label: label(minutes) }));

/** Combien de temps une approbation avec Touch ID ouvre toutes les pages privées à un agent. */
export function AgentSessionMinutesRow() {
  const minutes = useSyncExternalStore(agentSessionMinutes.subscribe, agentSessionMinutes.get);
  return <div className="settings-panel-row">
    <div className="settings-panel-label">
      <strong>{shellText('Durée d’accès des agents')}</strong>
      <small>{shellText('Après votre Touch ID, un agent peut lire, modifier et créer toutes vos pages privées pendant ce temps.')}</small>
    </div>
    <Choice attribute="data-desktop-settings-agent-minutes" label={shellText('Durée d’accès des agents')}
      value={String(minutes)} options={options} onChange={(next) => agentSessionMinutes.set(Number(next))}/>
  </div>;
}
