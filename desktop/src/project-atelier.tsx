import { DEFAULT_THEMES, getFiletypeFromFileName, parseDiffFromFile, preloadHighlighter } from '@pierre/diffs';
import { File as CodeFile, FileDiff } from '@pierre/diffs/react';
import {
  Bot, ChevronDown, ChevronRight, ChevronUp, FileText, Folder, GitBranch, GitCommitHorizontal, Maximize2,
  Minimize2, Play, Plus, RefreshCw, Sparkles, Square, SquareTerminal, Trash2, type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, TextField } from './components';
import {
  projectConfig, type AgentKind, type ProjectAction, type ProjectApi, type ProjectChange, type ProjectDiff,
  type DemandesApi, type ProjectEntry, type ProjectFile, type ProjectInfo, type ProjectSecret, type SecretsApi,
  type StoredSecret, type TerminalApi,
} from './project-api';
import { DemandesPanel } from './project-demandes';
import { SecretsButton, SecretsPanel } from './project-secrets';
import { ago, plural } from './project-time';
import {
  AGENT_LABELS, closeTerminal, ensureShell, focusTerminal, openTerminal, subscribeTerminals, terminalsFor,
} from './project-terminals';
import type { ProjectLink } from './project-links';
import { shellText } from './shell-i18n';
import './project-atelier.css';

export interface AtelierOptions {
  link?: ProjectLink;
  /** Titre de la page parente qui porte le lien, quand cette page en hérite. */
  inheritedFrom?: string;
  api?: ProjectApi;
  /** Vrais terminaux ; absents hors de l'app pour macOS. */
  terminals?: TerminalApi;
  /** Secrets du trousseau déclarés dans blok.json ; absents hors de l'app pour macOS. */
  secrets?: SecretsApi;
  /** Demandes à l'assistant (commande `demande`) ; absentes hors de l'app pour macOS. */
  demandes?: DemandesApi;
  onLink(root: string): void;
  onUnlink(): void;
}

type Panel = 'file' | 'diff' | 'preview';
type Line = { kind: 'stdout' | 'stderr' | 'note'; text: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const themeType = () => (document.documentElement.dataset.blokTheme === 'light' ? 'light' : 'dark');

const LinkFolder = ({ onLink }: { onLink(root: string): void }) => {
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    try {
      onLink(path);
    } catch (reason) {
      setError(message(reason));
    }
  }
  return (
    <form className="blok-atelier-empty" onSubmit={submit}>
      <Folder aria-hidden="true" size={28} />
      <h2>{shellText('Relier cette page à un dossier de code')}</h2>
      <p>
        {shellText('La page devient un projet : son Atelier montre les fichiers, git et une console, lus directement sur ce Mac. Rien n’est copié dans Blok.')}
      </p>
      <TextField
        aria-label={shellText('Chemin du dossier')}
        placeholder="~/Blok/projets/assistant"
        value={path}
        onChange={(event) => setPath(event.currentTarget.value)}
        onInput={(event) => setPath(event.currentTarget.value)}
      />
      {error && <p role="alert">{error}</p>}
      <Button type="submit">{shellText('Relier le dossier')}</Button>
    </form>
  );
};

const Tree = ({ entries, changes, selected, onOpen, onPrefetch }: {
  entries: ProjectEntry[]; changes: Map<string, ProjectChange['status']>; selected?: string;
  onOpen(path: string): void; onPrefetch(path: string): void;
}) => {
  const [closed, setClosed] = useState(new Set<string>());
  const visible = entries.filter((entry) => {
    const parts = entry.path.split('/');
    return parts.slice(0, -1).every((_, index) => !closed.has(parts.slice(0, index + 1).join('/')));
  });
  return (
    <ul className="blok-atelier-tree" aria-label={shellText('Fichiers du projet')}>
      {visible.map((entry) => {
        const depth = entry.path.split('/').length - 1;
        const name = entry.path.split('/').at(-1);
        const status = changes.get(entry.path);
        const isOpen = !closed.has(entry.path);
        return (
          <li key={entry.path}>
            <button
              type="button"
              data-project-path={entry.path}
              aria-current={selected === entry.path ? 'true' : undefined}
              aria-expanded={entry.kind === 'dir' ? isOpen : undefined}
              style={{ paddingInlineStart: 8 + depth * 14 }}
              onPointerOver={entry.kind === 'file' ? () => onPrefetch(entry.path) : undefined}
              onClick={() => {
                if (entry.kind === 'file') return onOpen(entry.path);
                const next = new Set(closed);
                if (isOpen) next.add(entry.path);
                else next.delete(entry.path);
                setClosed(next);
              }}
            >
              {entry.kind === 'dir'
                ? (isOpen ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />)
                : <FileText aria-hidden="true" size={14} />}
              <span>{name}</span>
              {status && <span className="blok-atelier-status" data-status={status}>{status}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
};

const AGENTS: AgentKind[] = ['shell', 'claude', 'codex'];
const AGENT_ICONS = { shell: SquareTerminal, claude: Sparkles, codex: Bot } satisfies Record<AgentKind, LucideIcon>;
type Section = 'terminal' | 'output';

const IconButton = ({ label, onClick, children }: { label: string; onClick(): void; children: React.ReactNode }) => (
  <button type="button" className="blok-atelier-icon" aria-label={label} title={label} onClick={onClick}>{children}</button>
);

const Console = ({ root, api, actions, terminals }: {
  root: string; api: ProjectApi; actions: ProjectAction[]; terminals?: TerminalApi;
}) => {
  const [pending, setPending] = useState<ProjectAction>();
  const [runId, setRunId] = useState<string>();
  const [lines, setLines] = useState<Line[]>([]);
  const [section, setSection] = useState<Section>(terminals ? 'terminal' : 'output');
  const [active, setActive] = useState<string>();
  const [collapsed, setCollapsed] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [height, setHeight] = useState(300);
  const sessions = useSyncExternalStore(subscribeTerminals, () => terminalsFor(root));
  useEffect(() => {
    if (terminals && section === 'terminal' && !collapsed) ensureShell(root, terminals);
  }, [root, terminals, section, collapsed]);
  const clamp = (value: number) => Math.round(Math.min(Math.max(value, 120), 2000));
  function resizeBy(delta: number) {
    setMaximized(false);
    setCollapsed(false);
    setHeight((previous) => clamp(previous + delta));
  }
  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    const startY = event.clientY;
    const startHeight = height;
    setMaximized(false);
    setCollapsed(false);
    const move = (moved: PointerEvent) => setHeight(clamp(startHeight + startY - moved.clientY));
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }
  const output = useRef<HTMLPreElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const shown = sessions.find((session) => session.key === active) ?? sessions.at(-1);
  useEffect(() => {
    output.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [lines]);
  useEffect(() => {
    if (!pane.current) return;
    pane.current.replaceChildren(...(shown && section === 'terminal' && !collapsed ? [shown.host] : []));
    if (shown && section === 'terminal' && !collapsed) focusTerminal(root, shown.key);
  }, [root, shown, section, collapsed]);
  function open(kind: AgentKind) {
    if (!terminals) return;
    setActive(openTerminal(root, kind, terminals).key);
    setSection('terminal');
    setCollapsed(false);
  }
  function ask(action: ProjectAction) {
    setSection('output');
    setCollapsed(false);
    setPending(action);
  }
  async function start(action: ProjectAction) {
    setPending(undefined);
    setLines([{ kind: 'note', text: `$ ${action.command}` }]);
    try {
      const id = await api.run(root, action.name, (event) => {
        if (event.kind === 'exit') {
          setRunId(undefined);
          setLines((previous) => [...previous, { kind: 'note', text: `${shellText('Terminé')} (code ${event.code ?? '?'})` }]);
        } else if (event.text != null) {
          const text = event.text;
          setLines((previous) => [...previous, { kind: event.kind === 'stderr' ? 'stderr' : 'stdout', text }]);
        }
      });
      setRunId(id);
    } catch (reason) {
      setLines((previous) => [...previous, { kind: 'stderr', text: message(reason) }]);
    }
  }
  const hasOutput = actions.length > 0 || lines.length > 0 || Boolean(pending);
  const sections: Array<[Section, string]> = terminals
    ? [['terminal', shellText('Terminal')], ...(hasOutput ? [['output', shellText('Sortie')] as [Section, string]] : [])]
    : [['output', shellText('Sortie')]];
  return (
    <section className="blok-atelier-console" aria-label={shellText('Console')}
      data-collapsed={collapsed || undefined} data-maximized={maximized || undefined}
      style={collapsed || maximized ? undefined : { height }}>
      <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={shellText('Redimensionner le panneau')}
        aria-valuenow={height} aria-valuemin={120} className="blok-atelier-sash"
        onPointerDown={startDrag}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp') { event.preventDefault(); resizeBy(24); }
          if (event.key === 'ArrowDown') { event.preventDefault(); resizeBy(-24); }
        }} />
      <div className="blok-atelier-console-bar">
        <div role="tablist" aria-label={shellText('Sections du panneau')} className="blok-atelier-sections">
          {sections.map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={section === key}
              onClick={() => { setSection(key); setCollapsed(false); }}>{label}</button>
          ))}
        </div>
        <span className="blok-atelier-spacer" />
        {terminals && (
          <div className="blok-atelier-split">
            <IconButton label={shellText('Nouveau terminal')} onClick={() => open('shell')}><Plus aria-hidden="true" size={15} /></IconButton>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger render={<button type="button" className="blok-atelier-icon" />}
                aria-label={shellText('Choisir un terminal ou une action')} title={shellText('Choisir un terminal ou une action')}>
                <ChevronDown aria-hidden="true" size={14} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label={shellText('Terminaux et actions')}>
                {AGENTS.map((kind) => {
                  const Icon = AGENT_ICONS[kind];
                  return (
                    <DropdownMenuItem key={kind} onClick={() => open(kind)}>
                      <Icon aria-hidden="true" size={15} />{AGENT_LABELS[kind]}
                    </DropdownMenuItem>
                  );
                })}
                {actions.map((action) => (
                  <DropdownMenuItem key={action.name} disabled={Boolean(runId)}
                    onClick={() => ask(action)}>
                    <Play aria-hidden="true" size={15} />{`${shellText('Lancer')} ${action.name}`}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
        {terminals && shown && section === 'terminal' && (
          <IconButton label={shellText('Fermer le terminal actif')} onClick={() => closeTerminal(root, shown.key)}>
            <Trash2 aria-hidden="true" size={14} />
          </IconButton>
        )}
        {runId && (
          <IconButton label={shellText('Arrêter l’action')} onClick={() => void api.cancel(runId)}><Square aria-hidden="true" size={13} /></IconButton>
        )}
        <IconButton label={maximized ? shellText('Réduire le panneau') : shellText('Agrandir le panneau')}
          onClick={() => { setMaximized(!maximized); setCollapsed(false); }}>
          {maximized ? <Minimize2 aria-hidden="true" size={14} /> : <Maximize2 aria-hidden="true" size={14} />}
        </IconButton>
        <IconButton label={collapsed ? shellText('Déplier le panneau') : shellText('Replier le panneau')}
          onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <ChevronUp aria-hidden="true" size={15} /> : <ChevronDown aria-hidden="true" size={15} />}
        </IconButton>
      </div>
      {!collapsed && section === 'terminal' && (
        <div className="blok-atelier-terminals">
          <div ref={pane} className="blok-atelier-terminal" />
          {!sessions.length && (
            <p className="blok-atelier-muted blok-atelier-terminal-empty">
              {shellText('Ouvre un terminal, Claude ou Codex avec + ou ▾. Ils démarrent dans le dossier du projet.')}
            </p>
          )}
          {sessions.length > 0 && (
            <div role="tablist" aria-orientation="vertical" aria-label={shellText('Terminaux')} className="blok-atelier-sessions">
              {sessions.map((session) => {
                const Icon = AGENT_ICONS[session.kind];
                return (
                  <div key={session.key} role="tab" tabIndex={0} data-label={session.label}
                    aria-selected={shown?.key === session.key} data-exited={session.exited !== undefined || undefined}
                    onClick={() => setActive(session.key)}
                    onKeyDown={(event) => { if (event.key === 'Enter') setActive(session.key); }}>
                    <Icon aria-hidden="true" size={14} />
                    <span>{session.label}</span>
                    <button type="button" aria-label={`${shellText('Fermer')} ${session.label}`} title={shellText('Fermer')}
                      onClick={(event) => { event.stopPropagation(); closeTerminal(root, session.key); }}>
                      <Trash2 aria-hidden="true" size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {!collapsed && section === 'output' && (
        <div className="blok-atelier-output">
          <div className="blok-atelier-actions">
            {actions.map((action) => (
              <Button key={action.name} variant="ghost" type="button" title={action.command}
                disabled={Boolean(runId)} onClick={() => ask(action)}>
                <Play aria-hidden="true" size={13} />{action.name}
              </Button>
            ))}
          </div>
          {pending && (
            <div className="blok-atelier-confirm" data-project-confirm="">
              <span>{shellText('Lancer')} « {pending.name} » ? <code>{pending.command}</code></span>
              <Button type="button" onClick={() => void start(pending)}><Play aria-hidden="true" size={13} />{shellText('Lancer')}</Button>
              <Button variant="ghost" type="button" onClick={() => setPending(undefined)}>{shellText('Annuler')}</Button>
            </div>
          )}
          <pre ref={output} data-project-console-output="" aria-live="polite">
            {!lines.length && !actions.length && (
              <span data-kind="note">{shellText('Aucune action : ajoute « actions » dans blok.json ou des scripts dans package.json.')}{'\n'}</span>
            )}
            {lines.map((line, index) => <span key={index} data-kind={line.kind}>{line.text}{'\n'}</span>)}
          </pre>
        </div>
      )}
    </section>
  );
};

/** Prépare la coloration des langages du projet avant le premier fichier ouvert. */
function warmUp(entries: ProjectEntry[]) {
  const langs = [...new Set(entries.filter((entry) => entry.kind === 'file')
    .map((entry) => getFiletypeFromFileName(entry.path)).filter((lang) => lang !== 'text'))].slice(0, 8);
  if (!langs.length) return;
  void preloadHighlighter({ themes: [DEFAULT_THEMES.dark, DEFAULT_THEMES.light], langs }).catch(() => {});
}

const Workbench = ({ root, inheritedFrom, api, terminals, secrets, demandes, onUnlink }: {
  root: string; inheritedFrom?: string; api: ProjectApi; terminals?: TerminalApi; secrets?: SecretsApi; demandes?: DemandesApi; onUnlink(): void;
}) => {
  const [declared, setDeclared] = useState<ProjectSecret[]>();
  const [stored, setStored] = useState<StoredSecret[]>([]);
  const [secretsError, setSecretsError] = useState('');
  const [secretsOpen, setSecretsOpen] = useState(false);
  const loadSecrets = useCallback(async () => {
    if (!secrets) return;
    setSecretsError('');
    try {
      const [nextDeclared, nextStored] = await Promise.all([secrets.project(root), secrets.list()]);
      setDeclared(nextDeclared);
      setStored(nextStored);
    } catch (reason) {
      setSecretsError(message(reason));
    }
  }, [secrets, root]);
  useEffect(() => { void loadSecrets(); }, [loadSecrets]);
  const missing = declared?.filter((secret) => !secret.defined).length ?? 0;
  const [info, setInfo] = useState<ProjectInfo>();
  const [entries, setEntries] = useState<ProjectEntry[]>([]);
  const [actions, setActions] = useState<ProjectAction[]>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string>();
  const [panel, setPanel] = useState<Panel>('file');
  const [file, setFile] = useState<ProjectFile>();
  const [diff, setDiff] = useState<ProjectDiff>();
  const files = useRef(new Map<string, Promise<ProjectFile>>());
  const fetchFile = useCallback((path: string) => {
    let pending = files.current.get(path);
    if (!pending) {
      pending = api.read(root, path);
      files.current.set(path, pending);
      pending.catch(() => files.current.delete(path));
    }
    return pending;
  }, [api, root]);
  const load = useCallback(async () => {
    setError('');
    files.current.clear();
    try {
      const [nextInfo, tree, nextActions] = await Promise.all([api.inspect(root), api.tree(root), api.actions(root)]);
      setInfo(nextInfo);
      setEntries(tree.entries);
      // Les scripts de package.json se lancent déjà au terminal : seules les actions choisies pour Blok s'affichent.
      setActions(nextActions.filter((action) => action.source === 'blok.json'));
      warmUp(tree.entries);
    } catch (reason) {
      setError(message(reason));
    }
  }, [api, root]);
  useEffect(() => { void load(); }, [load]);
  const changes = useMemo(() => new Map(info?.changed.map((change) => [change.path, change.status])), [info]);
  const config = projectConfig(info?.config);
  async function open(path: string) {
    setSelected(path);
    setPanel('file');
    setDiff(undefined);
    setFile(undefined);
    try {
      setFile(await fetchFile(path));
    } catch (reason) {
      setError(message(reason));
    }
  }
  async function showDiff() {
    if (!selected) return;
    setPanel('diff');
    setDiff(undefined);
    try {
      setDiff(await api.diff(root, selected));
    } catch (reason) {
      setError(message(reason));
    }
  }
  const options = { themeType: themeType(), disableFileHeader: true } as const;
  return (
    <div className="blok-atelier">
      <header className="blok-atelier-header" data-project-header="">
        <Folder aria-hidden="true" size={16} />
        <strong>{info?.name ?? root.split('/').at(-1)}</strong>
        <span className="blok-atelier-muted blok-atelier-path" title={info?.root ?? root}>{root}</span>
        {inheritedFrom !== undefined && (
          <span className="blok-atelier-muted" data-project-inherited="">
            {shellText('Projet de « {v0} »', { v0: inheritedFrom })}
          </span>
        )}
        {info?.branch && <span className="blok-atelier-chip"><GitBranch aria-hidden="true" size={13} />{info.branch}</span>}
        {info && <span>{plural(info.changed.length, shellText('modification'), shellText('modifications'))}</span>}
        {info?.head && (
          <span className="blok-atelier-muted blok-atelier-commit">
            <GitCommitHorizontal aria-hidden="true" size={13} />{info.head.summary} · {ago(info.head.time)}
          </span>
        )}
        <span className="blok-atelier-spacer" />
        {secrets && <SecretsButton missing={missing} open={secretsOpen} onToggle={() => setSecretsOpen(!secretsOpen)} />}
        <Button variant="ghost" type="button" aria-label={shellText('Actualiser')} title={shellText('Actualiser')}
          onClick={() => { void load(); void loadSecrets(); }}>
          <RefreshCw aria-hidden="true" size={14} />
        </Button>
        {inheritedFrom === undefined && <Button variant="ghost" type="button" onClick={onUnlink}>{shellText('Délier')}</Button>}
      </header>
      {error && <p className="blok-atelier-error" role="alert">{error}</p>}
      {secrets && secretsOpen && (
        <SecretsPanel roots={[root, ...(info?.root ? [info.root] : [])]} api={secrets} declared={declared} stored={stored}
          error={secretsError} onChanged={loadSecrets} />
      )}
      {demandes && <DemandesPanel root={root} api={demandes} />}
      <div className="blok-atelier-body">
        <Tree entries={entries} changes={changes} selected={selected} onOpen={(path) => void open(path)}
          onPrefetch={(path) => void fetchFile(path).catch(() => {})} />
        <main className="blok-atelier-main">
          <div role="group" aria-label={shellText('Affichage')} className="blok-atelier-tabs">
            <button type="button" aria-pressed={panel === 'file'} disabled={!selected} onClick={() => setPanel('file')}>{shellText('Fichier')}</button>
            <button type="button" aria-pressed={panel === 'diff'} disabled={!selected} onClick={() => void showDiff()}>{shellText('Diff')}</button>
            {config.preview && (
              <button type="button" aria-pressed={panel === 'preview'} onClick={() => setPanel('preview')}>{shellText('Aperçu')}</button>
            )}
            {selected && panel !== 'preview' && <span className="blok-atelier-muted">{selected}</span>}
          </div>
          <div className="blok-atelier-view">
            {panel === 'preview' && config.preview && (
              <iframe title={shellText('Aperçu du projet')} src={config.preview} sandbox="allow-scripts allow-forms allow-same-origin" />
            )}
            {panel === 'file' && !file && (
              <p className="blok-atelier-muted">{selected ? shellText('Chargement…') : shellText('Choisis un fichier à gauche.')}</p>
            )}
            {panel === 'diff' && !diff && <p className="blok-atelier-muted">{shellText('Chargement…')}</p>}
            {panel === 'file' && file && (file.text != null
              ? <CodeFile file={{ name: file.path, contents: file.text }} options={options} />
              : <p className="blok-atelier-muted">{file.tooLarge ? shellText('Fichier trop lourd pour l’aperçu.') : shellText('Fichier binaire.')}</p>)}
            {panel === 'diff' && diff && (diff.binary || diff.tooLarge) && (
              <p className="blok-atelier-muted">{diff.tooLarge ? shellText('Fichier trop lourd pour le diff.') : shellText('Fichier binaire.')}</p>
            )}
            {panel === 'diff' && diff && !diff.binary && !diff.tooLarge && (diff.before === diff.after
              ? <p className="blok-atelier-muted">{shellText('Aucun changement depuis le dernier commit.')}</p>
              : <FileDiff
                  fileDiff={parseDiffFromFile({ name: diff.path, contents: diff.before ?? '' }, { name: diff.path, contents: diff.after ?? '' })}
                  options={{ ...options, diffStyle: 'unified' }}
                />)}
          </div>
        </main>
      </div>
      <Console root={root} api={api} actions={actions} terminals={terminals} />
    </div>
  );
};

const Atelier = ({ link, inheritedFrom, api, terminals, secrets, demandes, onLink, onUnlink }: AtelierOptions) => {
  if (!api) {
    return (
      <div className="blok-atelier-empty" data-project-unavailable="">
        <SquareTerminal aria-hidden="true" size={28} />
        <p>{shellText('L’Atelier lit les dossiers de ce Mac : ouvre cette page dans l’app Blok pour macOS.')}</p>
      </div>
    );
  }
  if (!link) return <LinkFolder onLink={onLink} />;
  return <Workbench key={link.root} root={link.root} inheritedFrom={inheritedFrom} api={api} terminals={terminals} secrets={secrets}
    demandes={demandes} onUnlink={onUnlink} />;
};

export function mountProjectAtelier(host: HTMLElement, options: AtelierOptions) {
  const root = createRoot(host);
  root.render(<Atelier {...options} />);
  return {
    update(next: AtelierOptions) {
      root.render(<Atelier {...next} />);
    },
    destroy() {
      root.unmount();
    },
  };
}
