import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { AgentKind, TerminalApi, TerminalEvent } from './project-api';

/**
 * Les terminaux de l'Atelier vivent ici, hors de React : passer en vue Document
 * puis revenir retrouve Claude ou le shell là où ils en étaient.
 */
export interface TerminalSession {
  key: string;
  kind: AgentKind;
  label: string;
  host: HTMLDivElement;
  exited?: number | null;
  error?: string;
}

interface Live extends TerminalSession {
  term: Terminal;
  opened?: boolean;
  fit: FitAddon;
  api: TerminalApi;
  ptyId?: string;
  observer?: ResizeObserver;
}

export const AGENT_LABELS: Record<AgentKind, string> = { shell: 'Terminal', claude: 'Claude', codex: 'Codex' };

const byRoot = new Map<string, Live[]>();
const NONE: TerminalSession[] = [];
/** Les dossiers où l'Atelier a déjà ouvert son shell de départ : fermé, il ne revient pas. */
const started = new Set<string>();
const listeners = new Set<() => void>();
let counter = 0;

function changed(root?: string) {
  // Un nouveau tableau, pour que React voie qu'un terminal a changé d'état.
  const list = root ? byRoot.get(root) : undefined;
  if (root && list) byRoot.set(root, [...list]);
  for (const listener of listeners) listener();
}

export function subscribeTerminals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function terminalsFor(root: string): TerminalSession[] {
  return byRoot.get(root) ?? NONE;
}

function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function cssColor(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export function openTerminal(root: string, kind: AgentKind, api: TerminalApi): TerminalSession {
  const host = document.createElement('div');
  host.className = 'blok-atelier-xterm';
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 12,
    theme: { background: cssColor('--desktop-canvas', '#191919'), foreground: cssColor('--desktop-ink', '#e6e6e6') },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const same = terminalsFor(root).filter((item) => item.kind === kind).length;
  const label = same ? `${AGENT_LABELS[kind]} ${same + 1}` : AGENT_LABELS[kind];
  const live: Live = { key: `t${++counter}`, kind, label, host, term, fit, api };
  byRoot.set(root, [...terminalsFor(root) as Live[], live]);
  term.onData((data) => {
    if (live.ptyId && live.exited === undefined) void api.write(live.ptyId, data);
  });
  let pending: ReturnType<typeof setTimeout> | undefined;
  live.observer = new ResizeObserver(() => {
    clearTimeout(pending);
    // Hors du rappel de l'observateur : redimensionner dedans relance une boucle.
    pending = setTimeout(() => refit(live), 0);
  });
  live.observer.observe(host);
  const onEvent = (event: TerminalEvent) => {
    if (event.kind === 'data' && event.data) term.write(decode(event.data));
    if (event.kind === 'exit') {
      live.exited = event.code ?? null;
      term.write(`\r\n\x1b[2m[${AGENT_LABELS[kind]} terminé]\x1b[0m\r\n`);
      changed(root);
    }
  };
  api.open(root, kind, term.cols, term.rows, onEvent).then(
    (id) => {
      live.ptyId = id;
    },
    (reason: unknown) => {
      live.error = reason instanceof Error ? reason.message : String(reason);
      live.exited = null;
      term.write(`\x1b[31m${live.error}\x1b[0m\r\n`);
      changed(root);
    },
  );
  changed();
  return live;
}

function refit(live: Live) {
  if (!live.opened || !live.host.isConnected || !live.host.clientWidth || !live.host.clientHeight) return;
  live.fit.fit();
  if (live.ptyId) void live.api.resize(live.ptyId, live.term.cols, live.term.rows);
}

/**
 * xterm mesure ses caractères à l'ouverture : on ne l'ouvre qu'une fois son
 * hôte affiché dans la page, sinon il dessine dans une surface de taille nulle.
 */
function reveal(live: Live) {
  if (!live.opened && live.host.isConnected) {
    live.term.open(live.host);
    live.opened = true;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      live.term.loadAddon(webgl);
    } catch {
      // Le rendu DOM d'xterm suffit si WebGL n'est pas disponible.
    }
  }
  // Pas requestAnimationFrame : WebKit le suspend quand la fenêtre n'est pas au premier plan.
  setTimeout(() => {
    refit(live);
    live.term.focus();
  }, 0);
}

function dispose(live: Live) {
  live.observer?.disconnect();
  if (live.ptyId && live.exited === undefined) void live.api.close(live.ptyId);
  live.term.dispose();
  live.host.remove();
}

export function closeTerminal(root: string, key: string): void {
  const list = byRoot.get(root) as Live[] | undefined;
  const live = list?.find((item) => item.key === key);
  if (!list || !live) return;
  if (live.ptyId) void live.api.close(live.ptyId);
  live.exited ??= null;
  dispose(live);
  byRoot.set(root, list.filter((item) => item !== live));
  changed();
}

/** À appeler quand l'hôte du terminal vient d'être placé dans la page. */
export function focusTerminal(root: string, key: string): void {
  const live = (terminalsFor(root) as Live[]).find((item) => item.key === key);
  if (live) reveal(live);
}

/** Ouvre le shell de départ, une seule fois par dossier, comme le panneau d'un éditeur. */
export function ensureShell(root: string, api: TerminalApi): TerminalSession | undefined {
  if (started.has(root) || terminalsFor(root).length) return undefined;
  started.add(root);
  return openTerminal(root, 'shell', api);
}

export function closeAllTerminals(): void {
  started.clear();
  for (const list of byRoot.values()) for (const live of list as Live[]) dispose(live);
  byRoot.clear();
  changed();
}
