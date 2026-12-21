import { KeyRound } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Button, TextField } from './components';
import type { ProjectSecret, SecretsApi, StoredSecret } from './project-api';
import { shellText } from './shell-i18n';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Mode = 'idle' | 'edit' | 'confirm';
type Status = { kind: 'pending' | 'done' | 'error'; text: string };

/** Bouton de l'en-tête : une pastille compte les secrets déclarés mais absents du trousseau. */
export const SecretsButton = ({ missing, open, onToggle }: { missing: number; open: boolean; onToggle(): void }) => (
  <Button variant="ghost" type="button" className="blok-atelier-secrets-trigger"
    aria-label={shellText('Secrets du projet')} title={shellText('Secrets du projet')}
    aria-expanded={open} onClick={onToggle}>
    <KeyRound aria-hidden="true" size={14} />
    {missing > 0 && <span className="blok-atelier-secrets-badge" data-secret-badge="">{missing}</span>}
  </Button>
);

const SecretRow = ({ secret, sharedWith, api, onChanged }: {
  secret: ProjectSecret; sharedWith: string[]; api: SecretsApi; onChanged(): Promise<void>;
}) => {
  const [mode, setMode] = useState<Mode>('idle');
  const [status, setStatus] = useState<Status>();
  // Champ non contrôlé : la valeur ne passe jamais par l'état React ni par un attribut du DOM.
  const field = useRef<HTMLInputElement>(null);
  async function save(event: FormEvent) {
    event.preventDefault();
    const value = field.current?.value ?? '';
    if (!value) return;
    setStatus({ kind: 'pending', text: shellText('Touch ID demandé…') });
    try {
      await api.set(secret.path, value);
      if (field.current) field.current.value = '';
      setMode('idle');
      setStatus({ kind: 'done', text: shellText('Enregistré dans le trousseau.') });
      await onChanged();
    } catch (reason) {
      setStatus({ kind: 'error', text: message(reason) });
    }
  }
  async function remove() {
    setStatus({ kind: 'pending', text: shellText('Touch ID demandé…') });
    try {
      await api.remove(secret.path);
      setMode('idle');
      setStatus({ kind: 'done', text: shellText('Supprimé du trousseau.') });
      await onChanged();
    } catch (reason) {
      setStatus({ kind: 'error', text: message(reason) });
    }
  }
  const pending = status?.kind === 'pending';
  return (
    <li className="blok-atelier-secret" data-secret-env={secret.env}>
      <div className="blok-atelier-secret-line">
        <code>{secret.env}</code>
        <span className="blok-atelier-muted blok-atelier-secret-path">{secret.path}</span>
        <span className="blok-atelier-secret-state" data-defined={secret.defined || undefined}>
          {secret.defined ? shellText('Défini') : shellText('Manquant')}
        </span>
        <span className="blok-atelier-spacer" />
        {mode === 'idle' && (
          <>
            <Button variant="ghost" type="button" disabled={pending}
              onClick={() => { setStatus(undefined); setMode('edit'); }}>{shellText('Définir…')}</Button>
            {secret.defined && (
              <Button variant="ghost" type="button" disabled={pending}
                onClick={() => { setStatus(undefined); setMode('confirm'); }}>{shellText('Supprimer')}</Button>
            )}
          </>
        )}
      </div>
      {sharedWith.length > 0 && (
        <p className="blok-atelier-muted blok-atelier-secret-note">{`${shellText('Partagé avec :')} ${sharedWith.join(', ')}`}</p>
      )}
      {mode === 'edit' && (
        <form className="blok-atelier-secret-form" onSubmit={(event) => void save(event)}>
          <TextField ref={field} type="password" autoComplete="off" spellCheck={false} autoFocus
            aria-label={`${shellText('Valeur de')} ${secret.env}`} disabled={pending} />
          <Button type="submit" disabled={pending}>{shellText('Enregistrer')}</Button>
          <Button variant="ghost" type="button" disabled={pending}
            onClick={() => { if (field.current) field.current.value = ''; setMode('idle'); setStatus(undefined); }}>
            {shellText('Annuler')}
          </Button>
        </form>
      )}
      {mode === 'confirm' && (
        <div className="blok-atelier-secret-form">
          <span>{shellText('Supprimer ce secret du trousseau ?')}</span>
          <Button type="button" disabled={pending} onClick={() => void remove()}>{shellText('Confirmer la suppression')}</Button>
          <Button variant="ghost" type="button" disabled={pending}
            onClick={() => { setMode('idle'); setStatus(undefined); }}>{shellText('Annuler')}</Button>
        </div>
      )}
      {status && (
        <p className="blok-atelier-secret-note" data-kind={status.kind} role={status.kind === 'error' ? 'alert' : 'status'}>
          {status.text}
        </p>
      )}
    </li>
  );
};

/** Panneau des secrets que `blok.json` déclare, sous l'en-tête de l'Atelier. */
export const SecretsPanel = ({ roots, api, declared, stored, error, onChanged }: {
  /** Chemins qui désignent ce projet, pour l'écarter de « Partagé avec ». */
  roots: string[]; api: SecretsApi; declared?: ProjectSecret[]; stored: StoredSecret[]; error: string;
  onChanged(): Promise<void>;
}) => {
  const usage = new Map(stored.map((item) => [item.path, item.usedBy]));
  return (
    <section className="blok-atelier-secrets" data-project-secrets="" aria-label={shellText('Secrets du projet')}>
      <p className="blok-atelier-muted">
        {shellText("Les valeurs restent dans le trousseau du Mac ; les terminaux et actions de ce projet les reçoivent en variables d'environnement.")}
      </p>
      {error && <p className="blok-atelier-secret-note" data-kind="error" role="alert">{error}</p>}
      {!declared && !error && <p className="blok-atelier-muted">{shellText('Chargement…')}</p>}
      {declared && !declared.length && (
        <p>
          {shellText('Ce projet ne déclare aucun secret : ajoute')}{' '}
          <code>{'"secrets": { "TELEGRAM_TOKEN": "telegram/bot" }'}</code>{' '}
          {shellText('dans son blok.json.')}
        </p>
      )}
      {declared && declared.length > 0 && (
        <ul className="blok-atelier-secret-list">
          {declared.map((secret) => (
            <SecretRow key={secret.env} secret={secret} api={api} onChanged={onChanged}
              sharedWith={(usage.get(secret.path) ?? []).filter((use) => !roots.includes(use.root)).map((use) => use.name)} />
          ))}
        </ul>
      )}
    </section>
  );
};
