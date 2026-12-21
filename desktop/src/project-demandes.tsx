import { PatchDiff } from '@pierre/diffs/react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Component, useCallback, useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './components';
import type { Demande, DemandeAgent, DemandeDiff, DemandeEtat, DemandesApi } from './project-api';
import { ago, plural } from './project-time';
import { shellText } from './shell-i18n';
import './project-demandes.css';

/** Relevé de la liste tant que la section est ouverte et la fenêtre visible. */
export const DEMANDES_POLL_MS = 5000;
const TEXT_LIMIT = 4000;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const themeType = () => (document.documentElement.dataset.blokTheme === 'light' ? 'light' : 'dark');

const STATE_LABELS = {
  en_attente: 'En attente',
  en_cours: 'En cours',
  a_valider: 'À valider',
  gardee: 'Gardée',
  annulee: 'Annulée',
  echec: 'Échec',
} satisfies Record<DemandeEtat, string>;

const AGENTS = [['claude', 'Claude'], ['codex', 'Codex']] satisfies Array<[DemandeAgent, string]>;

type Status = { kind: 'pending' | 'done' | 'error'; text: string };

/** Le patch d'une demande, fichier par fichier ; un texte qui n'en est pas un reste brut. */
function patches(text: string): { preamble: string; files: string[] } {
  const start = text.search(/^diff --git /m);
  if (start < 0) return { preamble: text, files: [] };
  const files = text.slice(start).split(/^(?=diff --git )/m).filter((part) => part.trim());
  return { preamble: text.slice(0, start), files };
}

/** Si la visionneuse refuse un patch, on montre le texte tel quel. */
class PatchFallback extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <pre data-demande-diff-text="">{this.props.text}</pre> : this.props.children;
  }
}

const DiffView = ({ diff }: { diff: DemandeDiff }) => {
  const { preamble, files } = patches(diff.text);
  const options = { themeType: themeType(), diffStyle: 'unified' } as const;
  return (
    <div className="blok-demande-diff">
      {preamble.trim() && <pre data-demande-diff-text="">{preamble.trimEnd()}</pre>}
      {files.map((patch, index) => (
        <PatchFallback key={index} text={patch}>
          <PatchDiff patch={patch} options={options} />
        </PatchFallback>
      ))}
      {!diff.text.trim() && <p className="blok-atelier-muted">{shellText('Aucun changement.')}</p>}
      {diff.truncated && <p className="blok-atelier-muted">{shellText('Diff tronqué à 200 Ko.')}</p>}
    </div>
  );
};

const Outcome = ({ demande }: { demande: Demande }) => (
  <dl className="blok-demande-outcome">
    {demande.resume && <><dt>{shellText('Résumé')}</dt><dd>{demande.resume}</dd></>}
    {demande.fichiers.length > 0 && (
      <>
        <dt>{plural(demande.fichiers.length, shellText('Fichier'), shellText('Fichiers'))}</dt>
        <dd><ul>{demande.fichiers.map((file) => <li key={file}><code>{file}</code></li>)}</ul></dd>
      </>
    )}
    {demande.tests && (
      <>
        <dt>{shellText('Tests')}</dt>
        <dd data-tests-ok={demande.tests.ok || undefined}>
          {demande.tests.resume || (demande.tests.ok ? shellText('OK') : shellText('En échec'))}
        </dd>
      </>
    )}
    {demande.commit && <><dt>{shellText('Commit')}</dt><dd><code>{demande.commit}</code></dd></>}
  </dl>
);

const DemandeCard = ({ demande, api, onChanged }: { demande: Demande; api: DemandesApi; onChanged(): Promise<void> }) => {
  const [status, setStatus] = useState<Status>();
  const [confirming, setConfirming] = useState(false);
  const [diff, setDiff] = useState<DemandeDiff>();
  const [diffOpen, setDiffOpen] = useState(false);
  const pending = status?.kind === 'pending';
  async function decide(kind: 'keep' | 'cancel') {
    setStatus({ kind: 'pending', text: kind === 'keep' ? shellText('Fusion en cours…') : shellText('Annulation en cours…') });
    try {
      const said = await (kind === 'keep' ? api.keep(demande.id) : api.cancel(demande.id));
      setConfirming(false);
      setDiffOpen(false);
      setStatus({ kind: 'done', text: said });
      await onChanged();
    } catch (reason) {
      setStatus({ kind: 'error', text: message(reason) });
    }
  }
  async function toggleDiff() {
    if (diffOpen) { setDiffOpen(false); return; }
    setDiffOpen(true);
    if (diff) return;
    try {
      setDiff(await api.diff(demande.id));
    } catch (reason) {
      setDiffOpen(false);
      setStatus({ kind: 'error', text: message(reason) });
    }
  }
  const danger = demande.etat === 'echec';
  return (
    <li className="blok-demande" data-demande-id={demande.id} data-etat={demande.etat}>
      <div className="blok-demande-line">
        <span className="blok-demande-state" data-demande-state="" data-danger={danger || undefined}>
          {shellText(STATE_LABELS[demande.etat])}
        </span>
        <span className="blok-atelier-muted">{ago(demande.creeLe)}</span>
        <span className="blok-atelier-muted">{demande.agent === 'codex' ? 'Codex' : 'Claude'}</span>
      </div>
      <p className="blok-demande-text">{demande.texte}</p>
      {demande.etat === 'echec' && demande.erreur && <p className="blok-demande-error">{demande.erreur}</p>}
      {demande.etat === 'a_valider' && (
        <>
          <Outcome demande={demande} />
          <div className="blok-demande-actions">
            <Button variant="ghost" type="button" aria-expanded={diffOpen} disabled={pending} onClick={() => void toggleDiff()}>
              {diffOpen ? shellText('Masquer le diff') : shellText('Voir le diff')}
            </Button>
            <span className="blok-atelier-spacer" />
            {!confirming && (
              <>
                <Button variant="ghost" type="button" disabled={pending}
                  onClick={() => { setStatus(undefined); setConfirming(true); }}>{shellText('Annuler')}</Button>
                <Button type="button" disabled={pending} onClick={() => void decide('keep')}>{shellText('Garder')}</Button>
              </>
            )}
          </div>
          {confirming && (
            <div className="blok-demande-actions" data-demande-confirm="">
              <span>{shellText('Supprimer la branche et ce travail ?')}</span>
              <span className="blok-atelier-spacer" />
              <Button variant="ghost" type="button" disabled={pending}
                onClick={() => setConfirming(false)}>{shellText('Garder le travail')}</Button>
              <Button type="button" disabled={pending} onClick={() => void decide('cancel')}>
                {shellText('Confirmer l’annulation')}
              </Button>
            </div>
          )}
          {diffOpen && (diff ? <DiffView diff={diff} /> : <p className="blok-atelier-muted">{shellText('Chargement…')}</p>)}
        </>
      )}
      {status && (
        <p className="blok-demande-note" data-kind={status.kind} role={status.kind === 'error' ? 'alert' : 'status'}>
          {status.text}
        </p>
      )}
    </li>
  );
};

const AskForm = ({ root, api, onCreated }: { root: string; api: DemandesApi; onCreated(): Promise<void> }) => {
  const [texte, setTexte] = useState('');
  const [agent, setAgent] = useState<DemandeAgent>('claude');
  const [status, setStatus] = useState<Status>();
  const pending = status?.kind === 'pending';
  const ready = texte.trim().length > 0 && texte.length <= TEXT_LIMIT && !pending;
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!ready) return;
    setStatus({ kind: 'pending', text: shellText('Envoi…') });
    try {
      await api.create(root, agent, texte.trim());
      setTexte('');
      setStatus(undefined);
      await onCreated();
    } catch (reason) {
      setStatus({ kind: 'error', text: message(reason) });
    }
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send();
  }
  return (
    <form className="blok-demandes-form" onSubmit={(event) => void send(event)}>
      <textarea data-blok-field="text" rows={2} value={texte} maxLength={TEXT_LIMIT} disabled={pending}
        placeholder={shellText('Demander à l’assistant…')} aria-label={shellText('Demander à l’assistant…')}
        onChange={(event) => setTexte(event.target.value)} onKeyDown={onKeyDown} />
      <div className="blok-demandes-form-row">
        <div role="group" aria-label={shellText('Agent')} className="blok-demandes-agents">
          {AGENTS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={agent === value} disabled={pending}
              onClick={() => setAgent(value)}>{label}</button>
          ))}
        </div>
        <span className="blok-atelier-spacer" />
        <Button type="submit" disabled={!ready}>{shellText('Envoyer')}</Button>
      </div>
      {status && (
        <p className="blok-demande-note" data-kind={status.kind} role={status.kind === 'error' ? 'alert' : 'status'}>
          {status.text}
        </p>
      )}
    </form>
  );
};

/** Demandes à l'assistant pour ce projet, en haut de l'Atelier, sous l'en-tête. */
export const DemandesPanel = ({ root, api }: { root: string; api: DemandesApi }) => {
  const [open, setOpen] = useState(true);
  const [items, setItems] = useState<Demande[]>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setItems(await api.list(root));
      setError('');
    } catch (reason) {
      setError(message(reason));
    }
  }, [api, root]);
  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      if (timer !== undefined || document.visibilityState === 'hidden') return;
      void load();
      timer = setInterval(() => void load(), DEMANDES_POLL_MS);
    };
    const onVisibility = () => (document.visibilityState === 'hidden' ? stop() : start());
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [open, load]);
  const waiting = items?.filter((item) => item.etat === 'a_valider').length ?? 0;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="blok-demandes" data-project-demandes="" aria-label={shellText('Demandes à l’assistant')}>
      <button type="button" className="blok-demandes-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron aria-hidden="true" size={14} />
        <span>{shellText('Demandes')}</span>
        {waiting > 0 && <span className="blok-demande-state">{`${waiting} ${shellText('à valider')}`}</span>}
      </button>
      {open && (
        <>
          <AskForm root={root} api={api} onCreated={load} />
          <p className="blok-atelier-muted blok-demandes-note">
            {shellText('Les demandes tournent en arrière-plan, même Blok fermé ; tu peux aussi écrire « assistant : … » sur Telegram.')}
          </p>
          {error && <p className="blok-demande-note" data-kind="error" role="alert">{error}</p>}
          {items && items.length > 0 && (
            <ul className="blok-demandes-list">
              {items.map((item) => <DemandeCard key={item.id} demande={item} api={api} onChanged={load} />)}
            </ul>
          )}
        </>
      )}
    </section>
  );
};
