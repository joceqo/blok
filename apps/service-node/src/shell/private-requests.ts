import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import type { PgPool } from '../db/pool.ts';
import { sessionDigest } from './session.ts';

/** Le temps laissé à la personne pour répondre. Passé ce délai : « sans réponse », jamais « oui ». */
export const REQUEST_TIMEOUT = 60_000;
/** Une écriture ne demande rien à l'écran : l'app répond tout de suite, ou pas. */
export const WRITE_TIMEOUT = 15_000;
/** Après un refus, plus aucune demande pour cette page pendant ce temps. */
export const REFUSAL_COOLDOWN = 5 * 60_000;
export const MAX_REASON = 200;
export const MAX_AGENT_NAME = 60;
/** Durée d'une session d'agent quand l'app n'en règle pas d'autre. */
export const AGENT_SESSION_MINUTES = 15;
export const MAX_AGENT_SESSION_MINUTES = 8 * 60;

export interface AgentRequest {
  /**
   * `unlock`, `make-private` : la personne répond, avec Touch ID.
   * `write`, `open`, `create` : rien à l'écran, l'app agit si sa clé est en mémoire (session en cours).
   */
  kind: 'unlock' | 'make-private' | 'write' | 'open' | 'create' | 'execute' | 'attach';
  page: string;
  /** Le libellé du jeton MCP : choisi par la personne, pas par l'agent. */
  agent: string;
  reason?: string;
  /** Une page créée à l'instant pour être privée : son vrai titre ne passe que par ici, en mémoire. */
  title?: string;
  fresh?: boolean;
  markdown?: string;
  /** Pour `unlock` : combien de minutes l'approbation ouvrira toutes les pages privées. */
  minutes?: number;
  /** Pour `execute` : le lot de commandes de l'agent ({ commands, expectRevision }), en JSON. */
  batch?: string;
  /** Pour `attach` : le fichier à chiffrer dans l'app puis joindre à la page, en base64. */
  file?: { name: string; type: string; content: string };
}
/** Le reçu que l'app rend avec sa réponse (le résultat du moteur d'édition), en JSON. */
export const MAX_DETAIL = 48 << 10;
export type AppMessage = ({ type: 'request'; id: string } & AgentRequest) | { type: 'close'; id: string };
export const appAnswers = ['approved', 'refused', 'done', 'locked', 'failed'] as const;
export type AppAnswer = typeof appAnswers[number];
export type Outcome = AppAnswer | 'timeout' | 'no-app' | 'disabled' | 'busy' | 'cooldown';

/** Une fenêtre de l'app. `enabled` : la capacité `private-pages-agent`, telle que réglée dans cette fenêtre. */
export interface AppWindow {
  actor: string;
  workspace: string;
  session: string;
  enabled: boolean;
  /** Combien de minutes une approbation ouvre toutes les pages privées à un agent, réglé dans l'app. */
  agentMinutes?: number;
}
type Mounted = { window: AppWindow; send(message: AppMessage): void };
type Pending = { actor: string; workspace: string; targets: Set<Mounted>; accepts: readonly AppAnswer[]; finish(outcome: Outcome, detail?: string): void };
export interface RequestLogEntry { at: string; kind: AgentRequest['kind']; page: string; agent: string; outcome: Outcome }

/** Une ligne de texte brut, bornée : ce qu'un agent envoie finit affiché à l'écran. */
export function cleanLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Les demandes d'un agent sur une page privée, en attente de la personne.
 *
 * Le serveur ne décide de rien : il porte la question à l'app ouverte et
 * rapporte sa réponse. Il n'a ni clé ni moyen d'approuver ; seule l'app, après
 * Touch ID, chiffre ou déchiffre. Tout est en mémoire.
 */
export class PrivateRequests {
  private readonly windows = new Set<Mounted>();
  private readonly pending = new Map<string, Pending>();
  private readonly asking = new Set<string>();
  private readonly refused = new Map<string, number>();
  /** Personne, espace et agent → fin de la session ouverte par sa dernière approbation. */
  private readonly sessions = new Map<string, number>();
  private readonly now: () => number;
  private readonly timeout: number;
  private readonly log: (entry: RequestLogEntry) => void;

  constructor(options: { now?: () => number; timeout?: number; log?: (entry: RequestLogEntry) => void } = {}) {
    this.now = options.now ?? Date.now;
    this.timeout = options.timeout ?? REQUEST_TIMEOUT;
    this.log = options.log ?? ((entry) => console.info('[private-requests] ' + JSON.stringify(entry)));
  }

  mount(window: AppWindow, send: Mounted['send']): () => void {
    const mounted = { window, send };
    this.windows.add(mounted);
    return () => {
      this.windows.delete(mounted);
      for (const request of this.pending.values()) {
        if (request.targets.delete(mounted) && request.targets.size === 0) request.finish('no-app');
      }
    };
  }

  availability(actor: string, workspace: string): 'ok' | 'no-app' | 'disabled' {
    const open = this.of(actor, workspace);
    if (open.length === 0) return 'no-app';
    return open.some(({ window }) => window.enabled) ? 'ok' : 'disabled';
  }

  /** Une demande d'approbation : une seule à la fois, et du silence après un refus. */
  async ask(actor: string, workspace: string, request: AgentRequest & { kind: 'unlock' | 'make-private' }): Promise<{ outcome: Outcome; retryIn?: number }> {
    const answer = await this.decide(actor, workspace, request);
    this.log({ at: new Date(this.now()).toISOString(), kind: request.kind, page: request.page, agent: request.agent, outcome: answer.outcome });
    return answer;
  }

  /** Les minutes réglées dans les fenêtres ouvertes de cet espace : la plus longue l'emporte. */
  sessionMinutes(actor: string, workspace: string): number {
    const set = this.of(actor, workspace).filter(({ window }) => window.enabled).map(({ window }) => window.agentMinutes ?? AGENT_SESSION_MINUTES);
    return set.length ? Math.max(...set) : AGENT_SESSION_MINUTES;
  }

  /** Après une approbation : toutes les pages privées de l'espace sont ouvertes à cet agent pour la durée réglée. */
  startSession(actor: string, workspace: string, principal: string): void {
    this.sessions.set(actor + '\n' + workspace + '\n' + principal, this.now() + this.sessionMinutes(actor, workspace) * 60_000);
  }

  /** Le temps qui reste à la session de cet agent, ou undefined si elle est finie. */
  sessionLeft(actor: string, workspace: string, principal: string): number | undefined {
    const key = actor + '\n' + workspace + '\n' + principal;
    const left = (this.sessions.get(key) ?? 0) - this.now();
    if (left > 0) return left;
    this.sessions.delete(key);
    return undefined;
  }

  /** L'app s'est verrouillée : plus aucun agent n'a de session dans cet espace. */
  endSessions(actor: string, workspace: string): void {
    const prefix = actor + '\n' + workspace + '\n';
    for (const key of [...this.sessions.keys()]) if (key.startsWith(prefix)) this.sessions.delete(key);
  }

  /** Une action sans écran sur une page privée : rien à approuver, l'app l'applique ou dit pourquoi non. */
  async relay(actor: string, workspace: string, request: AgentRequest & { kind: 'write' | 'open' | 'create' | 'execute' | 'attach' }): Promise<Outcome> {
    return (await this.run(actor, workspace, request)).outcome;
  }

  /** Comme `relay`, avec le reçu que l'app joint à sa réponse. */
  async run(actor: string, workspace: string, request: AgentRequest & { kind: 'write' | 'open' | 'create' | 'execute' | 'attach' }): Promise<{ outcome: Outcome; detail?: string }> {
    const available = this.availability(actor, workspace);
    const answer = available === 'ok' ? await this.exchange(actor, workspace, request, ['done', 'locked', 'failed'], Math.min(this.timeout, WRITE_TIMEOUT)) : { outcome: available };
    this.log({ at: new Date(this.now()).toISOString(), kind: request.kind, page: request.page, agent: request.agent, outcome: answer.outcome });
    return answer;
  }

  answer(window: Pick<AppWindow, 'actor' | 'workspace'>, id: string, answer: AppAnswer, detail?: string): boolean {
    const request = this.pending.get(id);
    if (!request || request.actor !== window.actor || request.workspace !== window.workspace) return false;
    request.finish(request.accepts.includes(answer) ? answer : 'failed', detail);
    return true;
  }

  private of(actor: string, workspace: string): Mounted[] {
    return [...this.windows].filter(({ window }) => window.actor === actor && window.workspace === workspace);
  }

  private async decide(actor: string, workspace: string, request: AgentRequest): Promise<{ outcome: Outcome; retryIn?: number }> {
    const available = this.availability(actor, workspace);
    if (available !== 'ok') return { outcome: available };
    const page = actor + '\n' + request.page;
    const until = this.refused.get(page) ?? 0;
    if (until > this.now()) return { outcome: 'cooldown', retryIn: until - this.now() };
    this.refused.delete(page);
    // Une seule fenêtre de demande à l'écran : la suivante attend la réponse à celle-ci.
    if (this.asking.has(actor)) return { outcome: 'busy' };
    this.asking.add(actor);
    try {
      const { outcome } = await this.exchange(actor, workspace, request, ['approved', 'refused', 'failed'], this.timeout);
      if (outcome === 'refused') this.refused.set(page, this.now() + REFUSAL_COOLDOWN);
      return { outcome };
    } finally {
      this.asking.delete(actor);
    }
  }

  private exchange(actor: string, workspace: string, request: AgentRequest, accepts: readonly AppAnswer[], timeout: number): Promise<{ outcome: Outcome; detail?: string }> {
    const targets = new Set(this.of(actor, workspace).filter(({ window }) => window.enabled));
    const id = randomUUID();
    return new Promise<{ outcome: Outcome; detail?: string }>((resolve) => {
      const timer = setTimeout(() => finish('timeout'), timeout);
      const finish = (outcome: Outcome, detail?: string): void => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        // Les fenêtres encore ouvertes referment leur demande : elle n'attend plus personne.
        for (const target of targets) {
          try { target.send({ type: 'close', id }); } catch { /* fenêtre partie */ }
        }
        resolve(detail === undefined ? { outcome } : { outcome, detail });
      };
      this.pending.set(id, { actor, workspace, targets, accepts, finish });
      for (const target of [...targets]) {
        try { target.send({ type: 'request', id, ...request }); } catch { targets.delete(target); }
      }
      if (targets.size === 0) finish('no-app');
    });
  }
}

export const privateRequests = new PrivateRequests();

/**
 * Le canal de l'app : elle écoute les demandes (GET, flux d'événements) et y
 * répond (POST). Une session de l'app seulement — un jeton MCP n'est pas une
 * session, donc aucun agent ne peut répondre à sa propre demande.
 */
export function privateRequestRoutes(pool: PgPool, requests: PrivateRequests = privateRequests) {
  const router = new Hono();
  // Mounted at the root. A wildcard limit also rejects unrelated editor saves.
  router.all('/api/workspaces/:slug/private-requests', bodyLimit({ maxSize: MAX_DETAIL + (4 << 10) }), async (c) => {
    const session = sessionDigest(c);
    if (!session) return c.json({ error: 'Sign in required' }, 401);
    const { rows: [member] } = await pool.query<{ actor: string; workspace: string }>(
      `SELECT s.user_id AS actor, w.id AS workspace FROM sessions s
         JOIN memberships m ON m.user_id=s.user_id JOIN workspaces w ON w.id=m.workspace_id
       WHERE s.id=$1 AND s.expires_at>now() AND (w.slug=$2 OR w.id=$2) ORDER BY (w.slug=$2) DESC LIMIT 1`,
      [session, c.req.param('slug')]);
    if (!member) return c.json({ error: 'Sign in required' }, 401);
    const minutes = Number(c.req.query('agentMinutes'));
    const window: AppWindow = { ...member, session, enabled: c.req.query('enabled') !== '0',
      ...(Number.isInteger(minutes) && minutes > 0 ? { agentMinutes: Math.min(minutes, MAX_AGENT_SESSION_MINUTES) } : {}) };
    if (c.req.method === 'POST') {
      const data = await c.req.json<{ id?: unknown; answer?: unknown; detail?: unknown }>().catch(() => null);
      const answer = appAnswers.find((known) => known === data?.answer);
      if (typeof data?.id !== 'string' || !answer) return c.json({ error: 'Invalid answer' }, 400);
      if (data.detail !== undefined && (typeof data.detail !== 'string' || data.detail.length > MAX_DETAIL)) return c.json({ error: 'Invalid detail' }, 400);
      return requests.answer(window, data.id, answer, data.detail) ? c.body(null, 204) : c.json({ error: 'Expired request' }, 410);
    }
    if (c.req.method !== 'GET') return c.body(null, 405);
    return streamSSE(c, async (stream) => {
      const unmount = requests.mount(window, (message) => {
        void stream.writeSSE({ data: JSON.stringify(message) }).catch(unmount);
      });
      stream.onAbort(unmount);
      try {
        await stream.write(': ready\n\n');
        while (!stream.aborted && !stream.closed) {
          await stream.sleep(15000);
          if (!stream.aborted) await stream.write(': alive\n\n');
        }
      } finally {
        unmount();
      }
    });
  });
  return router;
}
