import { readSse } from '../../src/agent-models/sse';
import { createNavigationDialog } from './navigation-modal';
import { shellText } from './shell-i18n';

/** Ce que le serveur porte jusqu'à l'app : la demande d'un agent, ou sa fin. */
export interface AgentRequestMessage {
  type: 'request';
  id: string;
  kind: 'unlock' | 'make-private' | 'write';
  page: string;
  agent: string;
  reason?: string;
  /** Une page créée pour être privée : son vrai titre n'existe encore qu'ici. */
  title?: string;
  fresh?: boolean;
  markdown?: string;
}
export type AgentMessage = AgentRequestMessage | { type: 'close'; id: string };
export type AgentAnswer = 'approved' | 'refused' | 'done' | 'locked' | 'failed';

export interface JournalEntry {
  at: number;
  kind: AgentRequestMessage['kind'];
  page: string;
  agent: string;
  reason?: string;
  outcome: AgentAnswer | 'timeout';
}

const JOURNAL_SIZE = 200;

/** Les demandes des agents et leurs réponses, gardées sur ce Mac. Jamais le texte écrit. */
export function privateAgentJournal(workspace: string) {
  const key = 'blok:private-agent-journal:' + workspace;
  const list = (): JournalEntry[] => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(stored) ? stored as JournalEntry[] : [];
    } catch {
      return [];
    }
  };
  return {
    list,
    add(entry: JournalEntry): void {
      try {
        localStorage.setItem(key, JSON.stringify([entry, ...list()].slice(0, JOURNAL_SIZE)));
      } catch { /* Un journal plein ou interdit ne doit pas bloquer la réponse. */ }
    },
  };
}

/** Ce que l'app sait faire d'une demande. Tout ce qui touche à la clé passe par `touchId` d'abord. */
export interface PrivateRequestActions {
  /** Le titre à montrer : le vrai si l'app peut déjà le lire, sinon « Page privée ». */
  titleOf(page: string): Promise<string>;
  /** Un geste neuf, à chaque demande : rejette si la personne annule. */
  touchId(): Promise<void>;
  unlock(page: string): Promise<void>;
  makePrivate(page: string, options: { title?: string; fresh?: boolean }): Promise<void>;
  write(page: string, markdown: string): Promise<'done' | 'locked'>;
  journal: { add(entry: JournalEntry): void };
  /** La fenêtre n'est pas au premier plan : prévenir la personne. */
  notify?(text: string): void;
}

interface ApprovalDialog {
  answered: Promise<boolean>;
  close(): void;
}

/**
 * La demande, à l'écran. Tout ce qui vient de l'agent est posé en texte brut.
 * « Approuver » lance `approve` (Touch ID, puis l'action) ; un échec reste
 * affiché, et la personne réessaie ou refuse.
 */
function askApproval(request: AgentRequestMessage, title: string, approve: () => Promise<void>): ApprovalDialog {
  const heading = shellText(request.kind === 'unlock'
    ? '{v0} demande à ouvrir une page privée'
    : request.fresh ? '{v0} demande à créer une page privée' : '{v0} demande à rendre une page privée', { v0: request.agent });
  const dialog = createNavigationDialog(heading);
  const form = document.createElement('form');
  const line = (text: string, name?: string): HTMLParagraphElement => {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    if (name) paragraph.setAttribute(name, '');
    return paragraph;
  };
  const head = document.createElement('h2');
  const error = document.createElement('p');
  const refuse = document.createElement('button');
  const accept = document.createElement('button');
  form.setAttribute('data-private-agent-request', '');
  head.textContent = heading;
  error.setAttribute('role', 'alert');
  refuse.type = 'button';
  refuse.textContent = shellText('Refuser');
  accept.type = 'submit';
  accept.textContent = shellText('Approuver avec Touch ID');
  form.append(
    head,
    line(shellText('Page : {v0}', { v0: title }), 'data-private-agent-page'),
    line(shellText('Raison donnée : {v0}', { v0: request.reason ?? '' }), 'data-private-agent-reason'),
    line(shellText(request.kind === 'unlock'
      ? 'Si vous approuvez, {v0} pourra lire cette page et y ajouter du texte pendant 15 minutes. Elle se referme ensuite pour lui.'
      : 'Si vous approuvez, la page est chiffrée dans l’app. {v0} pourra la lire et y ajouter du texte pendant 15 minutes.', { v0: request.agent })),
    error, refuse, accept,
  );
  dialog.surface.append(form);

  let answered = false;
  let resolve!: (approved: boolean) => void;
  const answer = new Promise<boolean>((done) => { resolve = done; });
  const finish = (approved: boolean): void => {
    if (answered) return;
    answered = true;
    resolve(approved);
    dialog.close();
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (accept.disabled || answered) return;
    accept.disabled = true;
    error.textContent = '';
    approve().then(() => finish(true), (reason: unknown) => {
      error.textContent = reason instanceof Error ? reason.message : String(reason);
      accept.disabled = false;
    });
  });
  refuse.addEventListener('click', () => finish(false));
  // Fermer la fenêtre n'approuve rien.
  dialog.open(refuse, () => finish(false));
  return { answered: answer, close: () => finish(false) };
}

/** Répond aux demandes d'un agent. Une écriture ne montre rien ; le reste attend la personne. */
export function privateRequestHandler(actions: PrivateRequestActions) {
  const open = new Map<string, { dialog: ApprovalDialog; expired: boolean }>();
  const record = (request: AgentRequestMessage, outcome: JournalEntry['outcome']): void => {
    actions.journal.add({
      at: Date.now(), kind: request.kind, page: request.page, agent: request.agent,
      ...(request.reason ? { reason: request.reason } : {}), outcome,
    });
  };

  return {
    async handle(message: AgentMessage): Promise<AgentAnswer | undefined> {
      if (message.type === 'close') {
        const shown = open.get(message.id);
        if (shown) {
          shown.expired = true;
          shown.dialog.close();
        }
        return undefined;
      }
      if (message.kind === 'write') {
        const outcome = await actions.write(message.page, message.markdown ?? '').catch((): AgentAnswer => 'failed');
        record(message, outcome);
        return outcome;
      }
      const title = message.title ?? await actions.titleOf(message.page).catch(() => shellText('Page privée'));
      const { kind, page } = message;
      const dialog = askApproval(message, title, async () => {
        await actions.touchId();
        if (kind === 'unlock') await actions.unlock(page);
        else await actions.makePrivate(page, { title: message.title, fresh: message.fresh });
      });
      const shown = { dialog, expired: false };
      open.set(message.id, shown);
      actions.notify?.(shellText(kind === 'unlock'
        ? '{v0} demande à ouvrir une page privée'
        : '{v0} demande à rendre une page privée', { v0: message.agent }));
      const approved = await dialog.answered;
      open.delete(message.id);
      if (shown.expired) {
        record(message, 'timeout');
        return undefined;
      }
      record(message, approved ? 'approved' : 'refused');
      return approved ? 'approved' : 'refused';
    },
  };
}

/**
 * Écoute les demandes du serveur de l'espace et lui rend les réponses de l'app.
 * `enabled` est lu à chaque (re)connexion : coupée, la capacité fait répondre
 * « désactivé » aux outils sans qu'aucune demande n'arrive jusqu'ici.
 */
export async function servePrivateRequests(
  request: (query: string, init: RequestInit) => Promise<Response>,
  handle: (message: AgentMessage) => Promise<AgentAnswer | undefined>,
  enabled: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  let delay = 500;
  while (!signal.aborted) {
    try {
      const on = enabled();
      const response = await request(on ? '' : '?enabled=0', { method: 'GET', headers: { Accept: 'text/event-stream' }, signal });
      if (!response.headers.get('content-type')?.includes('text/event-stream')) return;
      delay = 500;
      for await (const event of readSse(response, signal)) {
        if (signal.aborted) return;
        let message: AgentMessage;
        try { message = JSON.parse(event.data) as AgentMessage; } catch { continue; }
        if (!on && message.type === 'request') continue;
        // Sans attendre : la fin d'une demande doit pouvoir arriver pendant qu'elle est à l'écran.
        void handle(message).then((answer) => {
          if (answer && !signal.aborted) return request('', { method: 'POST', signal, body: JSON.stringify({ id: message.id, answer }) });
          return undefined;
        }).catch(() => { /* Demande expirée ou serveur parti : rien à rendre. */ });
      }
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status && [401, 403, 404, 405].includes(status)) return;
    }
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, delay);
      signal.addEventListener('abort', finish, { once: true });
    });
    delay = Math.min(delay * 2, 10000);
  }
}
