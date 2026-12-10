import { redactAiSecrets } from '../../apps/service-node/src/shell/ai-egress';
import {asksForRows,asksForNextRows,planDatabase,stableRead} from './agent-chat/database-tool';
import {correctionOf,confirmsAnswer} from './agent-chat/feedback';
import type {ChatDatabases} from './agent-chat/database-tool';
import type {ChatFeedback} from './agent-chat/feedback';
import { isEscapeConsumed } from '../components/utils/consumed-escape';
/**
 * Host chrome for the assistant: a button that opens a panel. The in-editor
 * Ask AI bar is Blok's. This panel calls the host model (a CLI by default) and does not run
 * blok_* tools itself.
 */

import type { AgentModel, AgentModelMessage, AgentModelResponse } from '../../types/api';
import { attachmentContext, attachmentImages, type ChatAttachment } from './agent-chat/attachments';
import { createChatComposer, type ChatDraftTools, type ChatSkill } from './agent-chat/composer';
import { mountPanelView, type Conversation, type ChatStep, type PanelMode, type Turn } from './agent-chat/panel';
import './agent-chat/styles.css';
import { createCliAgentModel, inspectCli, providerLabel, type CliCommand, type CliStatus } from './agent-model';
import { readAgentSettings, subscribeAgentSettings } from './agent-settings';
import './agent-assistant.css';

export interface AgentAssistantProvider { id: string; label: string }

interface LinkedChat {
  id: string;
  turns: Pick<Turn, 'question' | 'answer' | 'label' | 'sources' | 'contextPages'>[];
}

/** One page of a history. `nextCursor` is present only when another follows. */
export interface ChatHistoryPage {
  chats: LinkedChat[];
  nextCursor?: string;
}

export interface AgentAssistantOptions {
  editorSlot?: HTMLElement;
  databases?:ChatDatabases;
  recordFeedback?(id:string,value:ChatFeedback):void;
  acceptAttachments?: boolean;
  skills?: readonly ChatSkill[];
  getSkills?(provider: string): readonly ChatSkill[];
  supportsWebSearch?(providerId: string): boolean;
  approval?: {read(): 'always' | 'review'; write(mode: 'always' | 'review'): void};
  /**
   * Where the transcript survives a reload. A conversation lived only in this
   * object, so closing the window threw away everything that had been said —
   * and the sidebar's list of chats, which reads the same memory, emptied with
   * it. What is handed over is the `snapshot` shape: no drafts, no
   * attachments, and none of the record's data-URL thumbnails, which would
   * fill any store they were written to.
   */
  chatHistory?: {
    /**
     * A store on disk answers at once and is restored before the first paint.
     * A store behind a server answers later: hand back a promise and the panel
     * adopts it when it lands — but only while nothing has been said yet.
     *
     * A page carries `nextCursor` only when a further page exists, so the
     * panel offers to fetch one exactly when there is one to fetch. An array
     * means the whole history, with nothing left to ask for.
     */
    read(cursor?: string): LinkedChat[] | Promise<LinkedChat[] | ChatHistoryPage>;
    write(chats: LinkedChat[]): void;
  };
  chatLinks?: {
    copy(chat: LinkedChat): Promise<void>;
    save(chat: LinkedChat): void;
    read(id: string): LinkedChat | undefined;
  };
  onOpenChange?(open: boolean): void;
  workspaceSearch?: {
    readablePages?(ids: string[], signal: AbortSignal): Promise<string[]>;
    find(query: string, signal: AbortSignal): Promise<{id: string; title: string; excerpt: string; blockId?: string; contextPageIds?: string[]; match?: 'fuzzy'}[]>;
    /** `blockId` names the block the match came from, when the search could cite one. */
    open(id: string, blockId?: string): void;
  };
  editPage?: { available(): boolean; open(): void };
  /** Visible text of the currently open page, read when the question is sent. */
  getPageText: () => string;
  /**
   * The open page's images, as data URLs, read only when the page itself is
   * being sent. A page whose meaning lives in two screenshots reads as two
   * captions to a model that is handed the text alone — it answers honestly
   * that it cannot see them, which is the right answer to the wrong input.
   */
  getPageImages?: (signal: AbortSignal) => Promise<string[]>;
  getPageLinkIds?(): string[];
  getPageTitle?: () => string;
  /** Closes the panel, then the host opens provider settings. */
  openSettings: () => void;
  /** Host-specific provider inspection, e.g. Tauri's native CLI bridge. */
  inspectProvider?: (command: CliCommand, signal: AbortSignal) => Promise<CliStatus>;
  /** Host-specific model, leaving the Node CLI adapter as the default. */
  /**
   * `kind` separates a deed from a heartbeat. A deed — a web search, a command,
   * a tool call — is what the turn DID, and belongs in the activity record. A
   * heartbeat — connecting, preparing, thinking — is the same moment reported
   * again; it belongs in the live line only. A caller that says nothing is
   * taken at its word and recorded, so an adapter that cannot tell them apart
   * loses nothing.
   */
  modelFor?(providerId: string, onProgress: (status: string, kind?: 'deed' | 'beat') => void, webSearch?: boolean): AgentModel;
  /** When supplied, the host manages selection through this settings key. */
  providerSettingsKey?: string;
  /** Preferred connected provider when this panel opens. */
  preferredProvider?: () => string | null;
  /** Host discovery replaces the default CLI list. IDs are opaque to this panel. */
  listProviders?: (signal: AbortSignal) => Promise<AgentAssistantProvider[]>;
  /** Persist the user's provider/model choice in the host. */
  onProviderSelected?: (providerId: string) => void;
}

export interface AgentAssistantHandle {
  refreshPageActions(): void;
  searchableChats(): {id: string; title: string; excerpt: string}[];
  openChat(id: string): void;
  newChat(): void;
  element: HTMLElement;
  editorSlot: HTMLElement;
  open: () => void;
  close: () => void;
  destroy: () => void;
  refreshProviders: () => Promise<void>;
}

const MODE_KEY = 'blok.shell.agent.panel-mode';
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;
const START_WIDTH = 392;

const SYSTEM = [
  'You are the writing assistant beside a Blok page.',
  'Reply in the user\'s language, in plain text.',
  'Do not claim you edited the page.',
].join('\n');

const readMode = (): PanelMode => {
  try {
    const value = localStorage.getItem(MODE_KEY);

    if (value === 'floating' || value === 'full' || value === 'side') return value;
  } catch {
    // Private mode starts on the side panel.
  }

  return 'side';
};

const writeMode = (mode: PanelMode): void => {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // The choice still applies to this page.
  }
};

const clampWidth = (value: number): number => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, value));

const historyLabel = (conversation: Conversation): string => {
  const first = conversation.turns.find((turn) => turn.question.trim() !== '');

  const text = first?.question || conversation.draft || '';
  if (!text.trim()) return 'Nouvelle conversation';

  const trimmed = text.trim().replace(/\s+/g, ' ');

  return trimmed.length > 48 ? `${trimmed.slice(0, 47)}…` : trimmed;
};

const answerOf = (response: AgentModelResponse): string => response.content
  .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
  .filter((text) => text.trim() !== '')
  .join('\n')
  .trim();

/** What the model says instead of an answer. Never shown: INSUFFICIENT replaces it. */
const SENTINEL = 'INSUFFICIENT_EVIDENCE';
const NO_PASSAGE = 'Je n’ai trouvé aucun passage pertinent dans les pages de cet espace auxquelles vous avez accès.';
const INSUFFICIENT = 'Les passages consultés ne donnent pas assez d’informations pour répondre à cette question.';
const SEARCH_INSTRUCTIONS = [
  'Answer only from the current page and numbered excerpts in the supplied data.',
  'For each claim from an excerpt, cite its number in square brackets, like [2].',
  `A shared topic alone is insufficient. If the evidence does not answer the question, return only ${SENTINEL}.`,
].join(' ');

const runningLabel = (label: string): string => `${label} répond…`;
const isCliCommand = (id: string): id is CliCommand => id === 'codex' || id === 'claude';

const makeButton = (label: string): HTMLButtonElement => {
  const node = document.createElement('button');

  node.type = 'button';
  node.textContent = label;

  return node;
};

/**
 * The assistant button and its panel. Modes are remembered. Provider buttons
 * use host discovery when provided, otherwise enabled, connected CLIs.
 */
export const mountAgentAssistant = (options: AgentAssistantOptions): AgentAssistantHandle => {
  const titleId = `blok-agent-title-${crypto.randomUUID()}`;
  const panelId = `blok-agent-panel-${crypto.randomUUID()}`;
  const shell = document.createElement('div');
  const bar = document.createElement('div');
  const toggle = makeButton('Assistant IA');
  const body = document.createElement('div');
  const editorSlot = options.editorSlot ?? document.createElement('div');
  const panel = document.createElement('div');
  const viewHost = document.createElement('div');
  viewHost.className = 'blok-chat-view';
  const view = mountPanelView(viewHost);
  let returnFocus: HTMLElement | null = null;
  let providerHint = '';
  let linkNotice = '';
  let noticeTimer: ReturnType<typeof setTimeout>;
  const linked = new Set<string>();
  const snapshot = (chat: Conversation): LinkedChat => ({
    id: chat.id,
    turns: chat.turns.filter(t => !t.pending && !t.cancelled && !t.error).map(({question, answer, label, sources, contextPages}) => ({question, answer, label, sources, contextPages})),
  });
  const resize = document.createElement('div');
  /** Everything said so far, written whenever a turn settles. */
  const remember = (): void => {
    if (!options.chatHistory) return;
    const kept = session.conversations.map(snapshot).filter(chat => chat.turns.length);
    try { options.chatHistory.write(kept); } catch { /* a full store loses history, not the turn */ }
  };
  // A stored turn keeps `question`; the `sent` text built around it when it
  // was asked is not worth storing. Filling it back in is what lets a reloaded
  // conversation be replayed: a turn without it reaches the provider adapter
  // as `content: undefined`, and every adapter maps over that text.
  const adopt = (saved: readonly LinkedChat[]): Conversation[] =>
    saved.filter(chat => chat.turns?.length)
      .map(chat => ({ id: chat.id, turns: chat.turns.map(turn => ({...turn, sent: turn.question, command: '', pending: false})) }));
  const pageOf = (answer: LinkedChat[] | ChatHistoryPage): ChatHistoryPage =>
    Array.isArray(answer) ? { chats: answer } : answer;
  /** Set when the store answers later; adopted once the panel is on screen. */
  let arriving: Promise<LinkedChat[] | ChatHistoryPage> | undefined;
  const restored = ((): Conversation[] => {
    try {
      const saved = options.chatHistory?.read() ?? [];
      if (!Array.isArray(saved)) { arriving = Promise.resolve(saved); return []; }
      return adopt(saved);
    } catch { return []; }
  })();
  const session = {
    open: false,
    mode: readMode(),
    width: START_WIDTH,
    historyOpen: false,
    /** Where the next page of older conversations starts, if there is one. */
    moreChats: undefined as string | undefined,
    loadingMore: false,
    conversations: (restored.length ? restored : [{ id: crypto.randomUUID(), turns: [] }]) as Conversation[],
    active: 0,
    picked: null as string | null,
    providers: [] as AgentAssistantProvider[],
    destroyed: false,
    statuses: [] as CliStatus[],
    run: null as AbortController | null,
    token: { id: 0 },
    inspect: null as AbortController | null,
  };
  const composerHandle = createChatComposer({
    acceptAttachments: options.acceptAttachments,
    approval: options.approval,
    skills: options.skills,
    getSkills: options.getSkills,
    supportsWebSearch: options.supportsWebSearch,
    hideProviderPicker: !!options.providerSettingsKey,
    providers: [],
    sendLabel: 'Envoyer à l\'assistant IA',
    onSend: (message, provider, attachments) => {
      if (!session.providers.some((item) => item.id === provider)) return;
      session.picked = provider;
      send(message, false, attachments, undefined, composerHandle.getTools());
    },
    onStop: () => { stopRun(); render(); },
    onProviderChange: (provider) => {
      if (!session.providers.some((item) => item.id === provider)) return;
      session.picked = provider; options.onProviderSelected?.(provider);
    },
  });
  composerHandle.field.addEventListener('input', () => {
    const conversation = current();
    if (conversation) conversation.draft = composerHandle.field.value;
  });
  shell.setAttribute('data-blok-agent-shell', '');
  bar.setAttribute('data-blok-agent-bar', '');
  toggle.setAttribute('data-blok-agent-toggle', '');
  toggle.setAttribute('aria-haspopup', 'dialog');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', panelId);
  body.setAttribute('data-blok-agent-body', '');
  editorSlot.setAttribute('data-blok-agent-editor', '');
  editorSlot.tabIndex = 0;
  editorSlot.setAttribute('role', 'region');
  editorSlot.setAttribute('aria-label', 'Page');
  panel.id = panelId;
  panel.setAttribute('data-blok-agent-panel', '');
  // Beside the document or floating over it, the panel shares the editor's
  // vertical band. Without this, dragging across an answer armed the block
  // lasso and selected the page underneath instead of the text.
  panel.setAttribute('data-blok-lasso-free', '');
  // Non-modal: the page editor stays reachable beside the panel, Escape closes
  // only the panel, and typing in the page is the point of "Cette page".
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', titleId);
  panel.setAttribute('hidden', '');
  composerHandle.submit.setAttribute('data-blok-agent-send', '');
  resize.setAttribute('data-blok-agent-resize', '');
  resize.setAttribute('role', 'separator');
  resize.setAttribute('aria-orientation', 'vertical');
  resize.setAttribute('aria-label', 'Largeur du panneau');
  resize.setAttribute('aria-valuemin', String(MIN_WIDTH));
  resize.setAttribute('aria-valuemax', String(MAX_WIDTH));
  resize.tabIndex = 0;
  panel.append(resize, viewHost);
  body.append(editorSlot, panel);
  bar.append(toggle);
  shell.append(bar, body);

  const current = (): Conversation | undefined => session.conversations[session.active];

  const stopRun = (): void => {
    session.token = { id: session.token.id + 1 };
    session.run?.abort();
    session.run = null;

    const conversation = current();
    const last = conversation?.turns[conversation.turns.length - 1];

    if (last !== undefined && last.pending) {
      last.pending = false;
      last.cancelled = true;
    }
  };

  const paintProviders = (usable: AgentAssistantProvider[]): void => {
    session.providers = usable;
    composerHandle.setProviders(usable, session.picked ?? undefined);
    render();
  };

  const refreshProviders = async (): Promise<void> => {
    if (session.destroyed) return;
    const gate = new AbortController();
    session.inspect?.abort(); session.inspect = gate;
    try {
      let usable: AgentAssistantProvider[];
      if (options.listProviders) {
        const listed = await options.listProviders(gate.signal);
        const ids = new Set<string>();
        usable = listed.filter((item) => {
          if (!item.id || ids.has(item.id)) return false;
          ids.add(item.id); return true;
        }).map((item) => ({id:item.id,label:item.label.trim() || item.id}));
      } else {
        const inspect = options.inspectProvider ?? ((command: CliCommand, signal: AbortSignal) => inspectCli(command, signal, true));
        const statuses = await Promise.all([inspect('codex',gate.signal),inspect('claude',gate.signal)]);
        if (gate.signal.aborted || session.inspect !== gate) return;
        session.statuses = statuses;
        const settings = readAgentSettings();
        usable = settings.order.filter((command) => {
          const status = statuses.find((item) => item.command === command);
          return status !== undefined && status.installed && status.connected && settings.enabled[command];
        }).map((command) => ({id:command,label:providerLabel(command)}));
      }
      if (gate.signal.aborted || session.inspect !== gate || session.destroyed) return;
      const preferred = options.preferredProvider?.();
      if (options.providerSettingsKey) {
        session.picked = preferred ?? usable[0]?.id ?? null;
        if (session.picked && !usable.some(item => item.id === session.picked)) {
          session.picked = null;
          providerHint = 'Le fournisseur choisi est indisponible. Vérifiez les réglages IA.';
          paintProviders([]);
          return;
        }
      } else if (!usable.some(item => item.id === session.picked)) {
        session.picked = preferred && usable.some(item => item.id === preferred) ? preferred : usable[0]?.id ?? null;
      }
      providerHint = 'Configurez un modèle dans les paramètres.';
      paintProviders(usable);
    } catch (error) {
      if (gate.signal.aborted || session.inspect !== gate || session.destroyed) return;
      session.picked = null;
      providerHint = error instanceof Error ? error.message : 'Impossible de charger les modèles disponibles.';
      paintProviders([]);
    }
  };

  const historyButton = () => panel.querySelector<HTMLButtonElement>('[data-blok-agent-history]');

  /**
   * Fetches the page of older conversations the store said follows this one.
   *
   * A failure drops the offer rather than leaving a button that does nothing:
   * `moreChats` is the one field saying both "there is more" and "here is how
   * to ask", so clearing it is how the panel says it could not.
   */
  const loadMoreChats = (): void => {
    const cursor = session.moreChats;
    if (!cursor || session.loadingMore || !options.chatHistory) return;
    session.loadingMore = true;
    render();
    void Promise.resolve(options.chatHistory.read(cursor)).then(answer => {
      if (session.destroyed) return;
      const page = pageOf(answer ?? []);
      const known = new Set(session.conversations.map(chat => chat.id));
      // Older conversations go under the ones already held, matching the order
      // the list paints them in. A repeat is dropped rather than shown twice.
      session.conversations = [...adopt(page.chats).filter(chat => !known.has(chat.id)), ...session.conversations];
      session.active += session.conversations.length - known.size;
      session.moreChats = page.nextCursor;
    }, () => { session.moreChats = undefined; }).finally(() => {
      if (session.destroyed) return;
      session.loadingMore = false;
      render();
    });
  };

  const paintPanel = (): void => {
    if (session.destroyed) return;
    view.update({
      titleId, open: session.open, mode: session.mode, conversations: session.conversations, active: session.active,
      historyOpen: session.historyOpen, historyLabel, composer: composerHandle.element,
      moreChats: session.moreChats, loadingMore: session.loadingMore, onLoadMore: loadMoreChats,
      providerHint: session.providers.length ? undefined : providerHint,
      canEdit: !!options.editPage?.available() && session.providers.some(provider => provider.id.startsWith('openai:')),
      // Read only while the welcome screen is up, which is the only thing it
      // decides. The page stays open BEHIND the full-screen assistant, so the
      // canvas still has text there — offering to summarise "this page" would
      // point at a page the reader cannot see. Full screen stands on its own.
      hasPage: session.conversations[session.active]?.turns.length
        ? true
        : session.mode !== 'full' && !!options.getPageText().trim(),
      onMode(mode) {
        session.mode = mode;
        session.historyOpen = false;
        writeMode(mode);
        render();
      },
      onHistory(open) { session.historyOpen = open; paintPanel(); },
      onSelect(index) {
        selectChat(index);
        render();
        if (composerHandle.field.disabled) historyButton()?.focus();
        else composerHandle.focus();
      },
      linkNotice,
      onCopyLink: options.chatLinks ? async () => {
        const chat = current()!;
        try {
          await options.chatLinks!.copy(snapshot(chat));
          linked.add(chat.id);
          linkNotice = 'Lien copié';
        } catch { linkNotice = 'Impossible de copier le lien.'; }
        if (session.destroyed) return;
        clearTimeout(noticeTimer);
        paintPanel();
        noticeTimer = setTimeout(() => { linkNotice = ''; paintPanel(); }, 2300);
      } : undefined,
      onNew: newChat,
      onClose: close,
      onSettings() { close(); options.openSettings(); },
      onEdit() {
        if (options.editPage?.available()) { close(); options.editPage.open(); }
      },
      onSend: send,
      onFeedback(turn,vote,reason) {
        if (!turn.feedbackId) return;
        const nextVote=reason ? 'down' : turn.feedback?.vote===vote ? undefined : vote;
        turn.feedback={...turn.feedback,vote:nextVote,reason:nextVote==='down' ? reason : undefined};
        options.recordFeedback?.(turn.feedbackId,turn.feedback);
        if (turn.learnedRead) options.databases?.memory?.put(turn.learnedRead.key,turn.feedback.vote==='up' ? turn.learnedRead.read : undefined);
        paintPanel();
      },
      onSource(id, blockId) {
        if (blockId && !options.workspaceSearch && options.databases) {options.databases.open(id,blockId);return;}
        if (blockId === undefined) options.workspaceSearch?.open(id);
        else options.workspaceSearch?.open(id, blockId);
      },
    });
  };

  const render = (): void => {
    const openLabel = session.open ? 'Fermer l\'assistant IA' : 'Ouvrir l\'assistant IA';

    toggle.textContent = 'Assistant IA';
    toggle.setAttribute('aria-label', openLabel);
    toggle.setAttribute('aria-expanded', session.open ? 'true' : 'false');

    if (session.open) panel.removeAttribute('hidden');
    else panel.setAttribute('hidden', '');

    panel.setAttribute('data-blok-agent-mode', session.mode);
    body.toggleAttribute('data-blok-agent-full', session.open && session.mode === 'full');
    panel.toggleAttribute('data-blok-agent-empty-view', current()?.turns.length === 0);
    panel.setAttribute('role', session.mode === 'full' ? 'region' : 'dialog');
    panel.style.setProperty('--blok-agent-width', `${session.width}px`);
    resize.setAttribute('aria-valuenow', String(session.width));

    if (session.open && session.mode === 'side') resize.removeAttribute('hidden');
    else resize.setAttribute('hidden', '');

    composerHandle.setRunning(session.run !== null);
    paintPanel();
  };

  const send = (question: string, pageAction = false, attachments?: ChatAttachment[], origin?:Turn, draftTools?: ChatDraftTools): void => {
    const text = question.trim();
    const command = session.picked;
    const conversation = current();

    if (text === '' || session.run !== null || command === null || conversation === undefined) return;

    const tools = draftTools ?? (origin?.question === text ? origin.tools : undefined);
    const skill = (options.getSkills?.(command) ?? options.skills)?.find(item => item.id === tools?.skill);
    if (tools?.skill && !skill) return;
    const web = !!tools?.web;
    pageAction ||= !!skill;
    const previous=conversation.turns.at(-1);
    const answered=previous?.feedbackId && !previous.error && !previous.cancelled && previous.answer ? previous : undefined;
    const correction=answered && !web && !pageAction ? correctionOf(text) : undefined;
    const confirmed=!pageAction && !web && !!answered && confirmsAnswer(text);
    if (answered && (correction || confirmed)) {
      answered.feedback={...answered.feedback,...(correction ? {correction:true} : {confirmation:true})};
      options.recordFeedback?.(answered.feedbackId!,answered.feedback);
      if (answered.learnedRead) options.databases?.memory?.put(answered.learnedRead.key,confirmed ? answered.learnedRead.read : undefined);
    }
    const repair=web || skill ? undefined : answered?.clarificationFor ?? (correction && answered ? {question:answered.learnedRead?.question ?? answered.question,answer:answered.answer} : undefined);
    const questionForSearch=repair
      ? (repair.question.slice(0,500)+' — '+(correction?.detail || text)).slice(0,1200) : text;
    const scopePage=options.databases?.currentPage() ?? '';
    const continuation=(origin ?? previous)?.nextRows;
    const more=asksForNextRows(text) && continuation ? continuation : undefined;
    // Explicit current-page actions need only the page. Other substantive questions can
    // consult readable workspace passages as well. A greeting requires neither context.
    const greeting = !skill && (confirmed || /^(bonjour|bonsoir|salut|coucou|merci|hello|hi|thanks)[!.?\s]*$/i.test(text));
    const targetsPage = /\b(cette page|ce document|la page (courante|actuelle|ouverte)|this (page|document)|current page)\b/i.test(text);
    const mentionsWorkspace = /\b(espace|workspace|autres? pages?|other pages?)\b/i.test(text);
    // A verb aimed at the model rather than at the pages — "réponds…",
    // "traduis ça". Searching anyway spent a round trip and filed passages
    // that shared a word with the order and nothing else. Verbs that ask the
    // workspace for something ("trouve", "liste", "montre") are NOT here, and
    // naming the workspace overrides the rule outright.
    const ordersTheModel = !skill && !mentionsWorkspace &&
      /^\s*(répond(s|ez)?|repond(s|ez)?|traduis|traduisez|reformule|corrige|réécris|reecris|convertis|calcule)\b/i.test(text);
    const page = (greeting || ((attachments?.length || web) && !targetsPage && !skill)) ? '' : options.getPageText().trim();
    const search = web || attachments?.length || greeting || pageAction || ordersTheModel || (targetsPage && !mentionsWorkspace) ? undefined : options.workspaceSearch;
    const instruction = skill ? [skill.prompt, text === skill.label ? '' : text].filter(Boolean).join('\n\n') : text;
    const sent = page ? `${instruction}\n\nPage:\n${page}` : instruction;
    const label = session.providers.find((item) => item.id === command)?.label ?? (isCliCommand(command) ? providerLabel(command) : command);
    const steps: ChatStep[] = [];
    /**
     * A row's duration is the span until the next one starts, so each deed is
     * closed by its successor and the last by the end of the turn.
     */
    let since = Date.now();
    const closeStep = (): void => {
      const now = Date.now();
      const last = steps.at(-1);
      if (last && last.ms === undefined) last.ms = now - since;
      since = now;
    };
    const note = (step: ChatStep): void => { closeStep(); steps.push(step); };
    if (page) note({label:'Page ouverte incluse', items:[{title:redactAiSecrets(options.getPageTitle?.().trim() || 'Page actuelle')}]});
    if (attachments?.length) note({label:'Pièces jointes préparées', items:attachments.map(file => ({
      title:file.kind === 'video' ? file.name + ' · ' + file.frames.length + (file.frames.length === 1 ? ' vue' : ' vues') + ' · sans son' : file.name,
    }))});

    const turn: Turn = { feedbackId:crypto.randomUUID(), question: text, tools, steps, attachments, sent, command, label, answer: '', pending: true, status: search ? 'Recherche dans l’espace…' : runningLabel(label) };
    /** The search's own row in the record, renamed once the answer names its sources. */
    let consulted: ChatStep | undefined;
    const checkPages = options.workspaceSearch?.readablePages;
    const contextPages = new Set<string>(page && scopePage ? [scopePage] : []);
    const openLinks = page ? options.getPageLinkIds?.() ?? [] : [];
    openLinks.forEach(id => contextPages.add(id));
    const pagesOf = (item: Turn) => item.contextPages ?? item.sources?.map(source => source.id) ?? [];
    // Workspace retrieval builds a fresh context. Only replay earlier page text
    // on other turns after checking the user's current access.
    const history = search || web ? [] : conversation.turns.filter(item =>
      item.sources === undefined && !item.pending && !item.error && !item.cancelled && item.answer !== '' &&
      (!greeting || !pagesOf(item).length));
    const prior: AgentModelMessage[] = [];
    const controller = new AbortController();
    const token = { id: session.token.id + 1 };

    conversation.draft = '';
    conversation.turns.push(turn);
    session.run = controller;
    session.token = token;
    session.historyOpen = false;
    composerHandle.setText('');
    render();

    void Promise.resolve().then(async () => {
      if (web && !options.supportsWebSearch?.(command)) throw new Error('La recherche web est indisponible avec le fournisseur actuel.');
      const previousPages = [...new Set(history.flatMap(pagesOf).concat(openLinks, repair && answered ? pagesOf(answered) : []))];
      const readable = new Set(checkPages && previousPages.length
        ? await checkPages(previousPages, controller.signal) : previousPages);
      controller.signal.throwIfAborted();
      if (openLinks.some(id => !readable.has(id))) throw new Error('Les accès aux liens de cette page ont changé. Actualise la page puis relance la question.');
      if (repair && answered) {
        if (pagesOf(answered).some(id => !readable.has(id))) throw new Error('Une page de la réponse précédente n’est plus accessible.');
        pagesOf(answered).forEach(id => contextPages.add(id));
      }
      for (const item of history) {
        const ids = pagesOf(item);
        if (ids.some(id => !readable.has(id))) continue;
        ids.forEach(id => contextPages.add(id));
        prior.push({role:'user', content:item.sent}, {role:'assistant', content:item.answer});
      }
      const getModel=(): AgentModel => {
        const model = options.modelFor?.(command, (status, kind) => {
        if (session.token !== token || !turn.pending || turn.status === status) return;
        status = redactAiSecrets(status);
        // "Connexion…", "Préparation…", "Réflexion…" are three readings of one
        // beat; filing each left a transcript of the machine where the record
        // should say what was consulted. A deed still earns its row.
        if (kind !== 'beat') note({label:status});
        turn.status = status; paintPanel();
      }, ...(web ? [true] as const : [])) ?? (isCliCommand(command) ? createCliAgentModel({command}) : null);
      if (!model) throw new Error('Ce modèle nécessite un adaptateur fourni par l’application.');
        return request => model({...request, messages:request.messages.map(message =>
          typeof message.content === 'string' ? {...message, content:redactAiSecrets(message.content)} : message)});
      };
      if (correction && !correction.detail && !attachments?.length) {
        turn.clarificationFor=repair;
        note({label:'Correction de la réponse précédente'});
        turn.label='';
        return 'J’ai mal interprété ta demande « '+answered!.question.slice(0,180)+' ». Quel point veux-tu que je reprenne ?';
      }
      if (confirmed) { turn.label='';note({label:'Retour pris en compte'});return 'Merci pour la confirmation.'; }
      const tool=options.databases;
      const originalQuestion=repair?.question ?? text;
      const eligible=tool && !web && !pageAction && !greeting && !attachments?.length;
      const key=eligible && !more ? await tool.memory?.key(scopePage,originalQuestion) : undefined;
      const saved=key && !repair ? tool?.memory?.get(key) : undefined;
      if (eligible && (more || saved || asksForRows(questionForSearch))) {
        turn.status='Consultation des bases…'; note({label:'Recherche des bases accessibles'});paintPanel();
        const plan=more ? {query:more,count:false} : await planDatabase(tool,questionForSearch,getModel,controller.signal,saved);
        if (key && saved && !plan?.reused) tool.memory?.put(key,undefined);
        controller.signal.throwIfAborted();
        if (plan && 'clarify' in plan && plan.clarify) {turn.label='';return plan.clarify;}
        if (plan?.query) {
          const result=await tool.query(plan.query,controller.signal);
          contextPages.add(plan.query.page);
          controller.signal.throwIfAborted();
          if (plan.reused) note({label:'Correction confirmée réutilisée'});
          if (key && plan.db && (repair || plan.reused)) {
            const read=stableRead(plan.query,!!plan.count,plan.db);
            if (read) turn.learnedRead={key,read,question:originalQuestion};
          }
          const filters=plan.query.filters.map(filter=>{
            const column=plan.db?.columns.find(c=>c.id===filter.column);
            const value=column?.options.find(o=>o.id===filter.value)?.label ?? filter.value;
            return (column?.name ?? filter.column)+' = '+value;
          });
          note({label:redactAiSecrets([result.title,...filters,result.total+' ligne(s)'].join(' · '))});
          turn.label='';

          const count=result.total+(result.total===1 ? ' ligne' : ' lignes');
          if (plan.count || !result.rows.length) return result.title+' — '+count+'.';
          const offset=plan.query.offset ?? 0;
          turn.sources=result.rows.map((r,i)=>({id:plan.query!.page,blockId:r.id,title:redactAiSecrets(r.title),number:offset+i+1}));
          if (result.nextOffset!==undefined) turn.nextRows={...plan.query,offset:result.nextOffset};
          return result.title+' — '+count+(offset || result.nextOffset ? ' (affichage '+(offset+1)+'–'+(offset+result.rows.length)+')' : '')+'.';
        }
      }
      let context = sent + attachmentContext(attachments ?? []);
      if ((pageAction || (targetsPage && !mentionsWorkspace)) && !page && !attachments?.length) {
        note({label:'Aucun texte sur la page ouverte'});
        turn.label = '';
        return 'Ouvre une page contenant du texte pour que je puisse répondre à son sujet.';
      }
      if (search) {
        controller.signal.throwIfAborted();
        turn.status='Recherche dans l’espace…';note({label:'Recherche dans l’espace'});paintPanel();
        const sources = await search.find(questionForSearch, controller.signal);
        controller.signal.throwIfAborted();
        for (const source of sources) {
          contextPages.add(source.id);
          source.contextPageIds?.forEach(id => contextPages.add(id));
        }
        turn.sources = sources.map(({id, title, blockId}, index) => ({id, title:redactAiSecrets(title), blockId, number: index + 1}));
        consulted = {
          label:sources.length ? (sources.length === 1 ? '1 passage trouvé' : sources.length + ' passages trouvés') + (sources.some(s=>s.match==='fuzzy') ? ' · orthographe approchée' : '') : 'Aucun passage trouvé',
          items:sources.map(({id, title, blockId}) => ({id, title:redactAiSecrets(title) || 'Page sans titre', blockId})),
        };
        note(consulted);
        if (!sources.length && !page) {
          turn.label = '';
          return NO_PASSAGE;
        }
        turn.status = runningLabel(label);
        paintPanel();
        context = JSON.stringify({ question: text, currentPage: page.slice(0, 5000),
          sources: sources.map(({title, excerpt}, index) => ({number:index + 1, title, excerpt})) });
      }
      if (repair) {
        note({label:'Reprise après correction'});
        context=JSON.stringify({previousQuestion:repair.question,previousAnswerToCorrect:repair.answer.slice(0,2000),
          correction:text,currentRequest:context});
      }
      const model = getModel();
      controller.signal.throwIfAborted();
      // Only what is actually being sent: with no page in the prompt, its
      // images are not context, they are someone else's document.
      const shown = page && options.getPageImages
        ? await options.getPageImages(controller.signal).catch(() => [])
        : [];
      controller.signal.throwIfAborted();
      const pictures = [...(attachments?.length ? attachmentImages(attachments) : []), ...shown];
      if (shown.length) note({label: shown.length === 1 ? 'Image de la page incluse' : `${shown.length} images de la page incluses`, images: shown});
      note({label:'Demande au modèle · ' + label});
      paintPanel();
      const response = await model({
        system: web ? SYSTEM + ' Use web search for this request and cite the source URLs you actually used.' : search ? SYSTEM + ' ' + SEARCH_INSTRUCTIONS : SYSTEM,
        ...(attachments?.length || pictures.length ? {images: pictures} : {}),
        messages: [...prior, {role:'user',content:context}], tools:[], signal:controller.signal,
        // A wall of text appearing at once reads as a freeze even when it was
        // quick. Each event is the whole answer so far, so redaction applies
        // to a complete prefix and never to a severed fragment.
        onStream: (event) => {
          if (event.type !== 'text' || session.token !== token || !turn.pending) return;
          const written = redactAiSecrets(event.text);
          // While the answer so far is still a prefix of the sentinel it may
          // yet BE the sentinel, whose machine word a sentence replaces once
          // the turn settles. Painting it would shout it at the reader first.
          if (SENTINEL.startsWith(written.trim())) return;
          turn.draft = written;
          paintPanel();
        },
      });
      const answer = answerOf(response);
      if (!turn.sources) return answer;
      const references = [...answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)]
        .flatMap(match => match[1].split(',').map(Number));
      const candidates = turn.sources;
      const insufficient = answer === SENTINEL || (!page && !references.length)
        || references.some(number => number < 1 || number > candidates.length);
      turn.sources = insufficient ? [] : candidates.filter(source => references.includes(source.number));
      // What was read stays listed — that is the trace. What the answer stood
      // on is named, so five titles sharing a word cannot pass for five
      // sources. Only known once the answer is in, never before.
      if (consulted && candidates.length) {
        const read = candidates.length + (candidates.length === 1 ? ' passage consulté' : ' passages consultés');
        const cited = turn.sources.length;
        consulted.label = read + ', ' + (cited ? cited + (cited === 1 ? ' cité' : ' cités') : 'aucun cité');
      }
      return insufficient ? INSUFFICIENT : answer;
    }).then(async answer => {
      controller.signal.throwIfAborted();
      const ids = [...contextPages];
      turn.contextPages = ids;
      if (checkPages && ids.length) {
        try {
          const readable = new Set(await checkPages(ids, controller.signal));
          if (!ids.every(id => readable.has(id))) throw new Error('Une page utilisée pour cette réponse n’est plus accessible. Relance la question pour utiliser les sources disponibles.');
        } catch (error) {
          turn.sources = undefined;
          turn.nextRows = undefined;
          turn.learnedRead = undefined;
          steps.length = 0;
          throw error;
        }
      }
      return redactAiSecrets(answer);
    }).then((answer) => {
      if (session.token !== token) return;

      turn.answer = answer;
      turn.pending = false;
      turn.draft = undefined;
      turn.error = false;
      closeStep();
      if (linked.has(conversation.id)) {
        try { options.chatLinks?.save(snapshot(conversation)); } catch { linkNotice = 'Impossible de mettre à jour le lien.'; }
      }
      remember();
      session.run = null;
      render();
    }, (error: unknown) => {
      if (session.token !== token) return;

      turn.pending = false;
      turn.draft = undefined;
      closeStep();
      if (!controller.signal.aborted) {
        turn.answer = redactAiSecrets(error instanceof Error ? error.message : String(error));
        turn.error = true;
      }
      session.run = null;
      render();
    });
  };

  function selectChat(index: number): void {
    if (session.active !== index) {
      const previous = current();
      if (previous) { previous.draft = composerHandle.field.value; previous.draftAttachments = composerHandle.getAttachments(); previous.draftTools = composerHandle.getTools(); }
      stopRun();
      composerHandle.setTools(session.conversations[index].draftTools ?? {});
      composerHandle.setAttachments(session.conversations[index].draftAttachments ?? []);
      composerHandle.setText(session.conversations[index].draft ?? '');
    }
    session.active = index;
    session.historyOpen = false;
  }

  const open = (): void => {
    if (!session.open && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) returnFocus = document.activeElement;
    session.open = true;
    options.onOpenChange?.(true);
    session.picked = null;
    render();
    void refreshProviders();
    composerHandle.focus();
  };

  const close = (): void => {
    const restore = panel.contains(document.activeElement);
    session.open = false;
    options.onOpenChange?.(false);
    session.historyOpen = false;
    render();
    if (restore) {
      const opener = returnFocus?.isConnected ? returnFocus : getComputedStyle(bar).display === 'none' ? editorSlot : toggle;
      if (opener.hidden) queueMicrotask(() => { if (!session.open) opener.focus({preventScroll:true}); });
      else opener.focus({preventScroll:true});
    }
    returnFocus = null;
  };

  toggle.addEventListener('click', () => {
    if (session.open) close();
    else open();
  });
  const newChat = (): void => {
    const conversation = current();

    if (conversation && (conversation.turns.length > 0 || composerHandle.field.value.trim() || composerHandle.getAttachments().length || composerHandle.getTools().skill || composerHandle.getTools().web)) {
      const blank = session.conversations.findIndex((chat,index) => index !== session.active && !chat.turns.length && !chat.draft && !chat.draftAttachments?.length && !chat.draftTools?.skill && !chat.draftTools?.web);
      if (blank === -1) session.conversations.push({ id: crypto.randomUUID(), turns: [] });
      selectChat(blank === -1 ? session.conversations.length - 1 : blank);
    }

    session.historyOpen = false;
    render();
    composerHandle.focus();
  };
  let releaseResize: (() => void) | undefined;
  const onPointerDown = (event: PointerEvent): void => {
    if (session.mode !== 'side' || !session.open) return;

    releaseResize?.();
    const startX = event.clientX;
    const startWidth = session.width;
    const move = (ev: PointerEvent): void => {
      session.width = clampWidth(startWidth + startX - ev.clientX);
      panel.style.setProperty('--blok-agent-width', `${session.width}px`);
      resize.setAttribute('aria-valuenow', String(session.width));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      releaseResize = undefined;
    };

    releaseResize = up;
    event.preventDefault();
    resize.setPointerCapture(event.pointerId);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  resize.addEventListener('pointerdown', onPointerDown);
  resize.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? 16 : -16;

    session.width = clampWidth(session.width + delta);
    panel.style.setProperty('--blok-agent-width', `${session.width}px`);
    resize.setAttribute('aria-valuenow', String(session.width));
  });

  const onPointerAway = (event: Event): void => {
    if (!session.historyOpen || !(event.target instanceof Element)) return;
    if (panel.contains(event.target) && event.target.closest('[data-blok-agent-menu="history"],[data-blok-agent-history]')) return;
    session.historyOpen = false;
    paintPanel();
  };

  const onKey = (event: KeyboardEvent): void => {
    if (panel.querySelector('[data-blok-chat-options][aria-expanded="true"],[data-blok-chat-approvals][aria-expanded="true"],[data-blok-chat-attach][aria-expanded="true"]')) return;
    if (event.defaultPrevented || isEscapeConsumed(event) || event.key !== 'Escape' || !session.open) return;

    event.preventDefault();
    event.stopPropagation();

    if (session.historyOpen) {
      session.historyOpen = false;
      render();
      historyButton()?.focus();

      return;
    }

    close();
  };

  document.addEventListener('pointerdown', onPointerAway);
  document.addEventListener('keydown', onKey);

  const onSettingsChanged = (): void => {
    if (options.providerSettingsKey) {
      session.picked = null;
      providerHint = '';
      paintProviders([]);
    }
    void refreshProviders();
  };
  const onStorage = (event: StorageEvent): void => {
    if (options.providerSettingsKey && (event.key === null || event.key === options.providerSettingsKey)) onSettingsChanged();
  };
  window.addEventListener('storage', onStorage);
  const unsubscribe = subscribeAgentSettings(onSettingsChanged);
  window.addEventListener('blok:ai-settings-changed', onSettingsChanged);

  render();
  // A server-held history arrives after the panel is already on screen. It is
  // adopted only while nothing has been said: a reader who started asking
  // before it landed must keep their own turn, not have an older one put in
  // its place.
  void arriving?.then(answer => {
    const [only] = session.conversations;
    if (session.destroyed || session.conversations.length !== 1 || only.turns.length) return;
    const page = pageOf(answer ?? []);
    const chats = adopt(page.chats);
    if (!chats.length) return;
    session.conversations = chats;
    session.moreChats = page.nextCursor;
    session.active = 0;
    render();
  }, () => undefined);
  void refreshProviders();

  return {
    newChat() { open(); newChat(); },
    searchableChats: () => session.conversations.filter(item => item.turns.length > 0).map(item => ({
      id: item.id,
      title: historyLabel(item),
      excerpt: item.turns.map(turn => [turn.question, turn.answer].filter(Boolean).join('\n')).join('\n\n'),
    })).reverse(),
    openChat(id) {
      let index = session.conversations.findIndex(item => item.id === id);
      if (index === -1) {
        const saved = options.chatLinks?.read(id);
        if (!saved) return;
        linked.add(id);
        index = session.conversations.push({id, turns: saved.turns.map(turn => ({
          ...turn, answer:redactAiSecrets(turn.answer), sources:turn.sources?.map(source => ({...source,title:redactAiSecrets(source.title)})), command: '', sent: turn.question, pending: false,
        }))}) - 1;
      }
      selectChat(index);
      open();
    },
    element: shell,
    editorSlot,
    open,
    close,
    refreshProviders,
    refreshPageActions: paintPanel,
    destroy: () => {
      session.destroyed = true;
      stopRun();
      session.inspect?.abort();
      releaseResize?.();
      clearTimeout(noticeTimer);
      composerHandle.destroy();
      view.destroy();
      unsubscribe();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('blok:ai-settings-changed', onSettingsChanged);
      document.removeEventListener('pointerdown', onPointerAway);
      document.removeEventListener('keydown', onKey);
      shell.remove();
    },
  };
};
