import { Channel } from '@tauri-apps/api/core';
import { nativeBridge } from './native-runtime';

export type ChangeStatus = 'M' | 'A' | 'D' | 'R' | '?';
export interface ProjectCommit { id: string; summary: string; author: string; time: number }
export interface ProjectChange { path: string; status: ChangeStatus }
export interface ProjectInfo {
  root: string;
  name: string;
  isGit: boolean;
  branch?: string | null;
  head?: ProjectCommit | null;
  changed: ProjectChange[];
  config?: string | null;
}
export interface ProjectEntry { path: string; kind: 'file' | 'dir'; size: number }
export interface ProjectTree { entries: ProjectEntry[]; truncated: boolean }
export interface ProjectFile { path: string; size: number; binary: boolean; text?: string | null; tooLarge: boolean }
export interface ProjectDiff {
  path: string;
  before?: string | null;
  after?: string | null;
  binary?: boolean;
  tooLarge?: boolean;
}
export interface ProjectAction { name: string; command: string; source: 'blok.json' | 'package.json' }
export interface RunEvent { kind: 'stdout' | 'stderr' | 'exit'; text?: string | null; code?: number | null }

/** Ce que l'Atelier demande au Mac. L'app native le fournit ; les tests passent un double. */
export interface ProjectApi {
  inspect(root: string): Promise<ProjectInfo>;
  tree(root: string): Promise<ProjectTree>;
  read(root: string, path: string): Promise<ProjectFile>;
  diff(root: string, path: string): Promise<ProjectDiff>;
  log(root: string, limit?: number): Promise<ProjectCommit[]>;
  actions(root: string): Promise<ProjectAction[]>;
  run(root: string, action: string, onEvent: (event: RunEvent) => void): Promise<string>;
  cancel(runId: string): Promise<boolean>;
}

export type AgentKind = 'shell' | 'claude' | 'codex';
export interface TerminalEvent { kind: 'data' | 'exit'; data?: string | null; code?: number | null }

/** Vrais terminaux (PTY) ouverts dans le dossier du projet. */
export interface TerminalApi {
  open(root: string, kind: AgentKind, cols: number, rows: number, onEvent: (event: TerminalEvent) => void): Promise<string>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<boolean>;
}

/** Une fois par chargement de page : les terminaux d'un chargement précédent sont orphelins. */
let reset: Promise<unknown> | undefined;

export function nativeTerminalApi(): TerminalApi | undefined {
  const native = nativeBridge();
  if (!native) return undefined;
  const call = <T>(command: string, args: Record<string, unknown>) => native.invoke(command, args) as Promise<T>;
  return {
    open: async (root, kind, cols, rows, onEvent) => {
      reset ??= call('terminal_reset', {}).catch(() => 0);
      await reset;
      const onOutput = new Channel<TerminalEvent>();
      onOutput.onmessage = onEvent;
      return call('terminal_open', { root, kind, cols, rows, onOutput });
    },
    write: (id, data) => call('terminal_write', { id, data }),
    resize: (id, cols, rows) => call('terminal_resize', { id, cols, rows }),
    close: (id) => call('terminal_close', { id }),
  };
}

/** Un projet qui reçoit un secret du trousseau. */
export interface SecretUse { name: string; root: string }
/** Un secret rangé dans le trousseau du Mac. Sa valeur ne quitte jamais le natif. */
export interface StoredSecret { path: string; updatedAt: number; usedBy: SecretUse[] }
/** Un secret que `blok.json` déclare : `"secrets": { "ENV": "chemin" }`. */
export interface ProjectSecret { env: string; path: string; defined: boolean }

/** Secrets du trousseau. Écrire ou supprimer demande Touch ID côté natif. */
export interface SecretsApi {
  list(): Promise<StoredSecret[]>;
  project(root: string): Promise<ProjectSecret[]>;
  set(path: string, value: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export function nativeSecretsApi(): SecretsApi | undefined {
  const native = nativeBridge();
  if (!native) return undefined;
  const call = <T>(command: string, args: Record<string, unknown>) => native.invoke(command, args) as Promise<T>;
  return {
    list: () => call('secrets_list', {}),
    project: (root) => call('secrets_project', { root }),
    set: (path, value) => call('secrets_set', { path, value }),
    remove: (path) => call('secrets_delete', { path }),
  };
}

export type DemandeEtat = 'en_attente' | 'en_cours' | 'a_valider' | 'gardee' | 'annulee' | 'echec';
export type DemandeAgent = 'claude' | 'codex';
/** Une demande d'amélioration que l'assistant exécute en arrière-plan (contrat `DEMANDES.md`). */
export interface Demande {
  id: string;
  creeLe: number;
  majLe: number;
  source: string;
  projet: { nom: string; root: string };
  agent: string;
  texte: string;
  etat: DemandeEtat;
  branche?: string | null;
  resume?: string | null;
  fichiers: string[];
  tests?: { ok: boolean; resume: string } | null;
  commit?: string | null;
  erreur?: string | null;
}
export interface DemandeDiff { text: string; truncated: boolean }

/** Demandes : Blok lit leurs fichiers ; créer, garder et annuler passent par la commande `demande`. */
export interface DemandesApi {
  list(root: string): Promise<Demande[]>;
  create(root: string, agent: DemandeAgent, texte: string): Promise<string>;
  keep(id: string): Promise<string>;
  cancel(id: string): Promise<string>;
  diff(id: string): Promise<DemandeDiff>;
}

export function nativeDemandesApi(): DemandesApi | undefined {
  const native = nativeBridge();
  if (!native) return undefined;
  const call = <T>(command: string, args: Record<string, unknown>) => native.invoke(command, args) as Promise<T>;
  return {
    list: (root) => call('demandes_list', { root }),
    create: (root, agent, texte) => call('demande_create', { root, agent, texte }),
    keep: (id) => call('demande_keep', { id }),
    cancel: (id) => call('demande_cancel', { id }),
    diff: (id) => call('demande_diff', { id }),
  };
}

/** Réglages lus dans `blok.json` à la racine du projet. */
export interface ProjectConfig { preview?: string }

export function projectConfig(raw: string | null | undefined): ProjectConfig {
  if (!raw) return {};
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return {};
    const preview = (data as { preview?: unknown }).preview;
    return typeof preview === 'string' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(preview)
      ? { preview }
      : {};
  } catch {
    return {};
  }
}

export function nativeProjectApi(): ProjectApi | undefined {
  const native = nativeBridge();
  if (!native) return undefined;
  const call = <T>(command: string, args: Record<string, unknown>) => native.invoke(command, args) as Promise<T>;
  return {
    inspect: (root) => call('project_inspect', { root }),
    tree: (root) => call('project_tree', { root }),
    read: (root, path) => call('project_read', { root, path }),
    diff: (root, path) => call('project_diff', { root, path }),
    log: (root, limit) => call('project_log', { root, limit }),
    actions: (root) => call('project_actions', { root }),
    run: (root, action, onEvent) => {
      const onOutput = new Channel<RunEvent>();
      onOutput.onmessage = onEvent;
      return call('project_run', { root, action, onOutput });
    },
    cancel: (runId) => call('project_cancel', { runId }),
  };
}
