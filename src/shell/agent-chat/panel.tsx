import {feedbackReasons,type ChatVote,type ChatFeedback,type FeedbackReason} from './feedback';
import type {DatabaseQuery} from '../../../apps/service-node/src/shell/database-reader';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  ArrowDown, ArrowUpRight, Check, ChevronDown, CircleHelp, Copy, Ellipsis, FileText, Lightbulb, Link2, List, Maximize2,
  ThumbsUp, ThumbsDown, MessageCircle, MessageCirclePlus, Minus, PanelRight, PictureInPicture2, RotateCcw, Settings2,
} from 'lucide';
import { MessageScroller } from '@shadcn/react/message-scroller';
import { Menu } from '@base-ui/react/menu';
import { Icon } from './icon';
import { quickActions } from './quick-actions';
import mascot from '../../../docs/public/logo-no-sign.png';

import type { ChatDraftTools } from './composer';
import type { ChatAttachment } from './attachments';
import { AttachmentPreview } from './attachment-preview';

export type PanelMode = 'side' | 'floating' | 'full';
export interface ChatStep {
  label: string;
  items?: {title: string; id?: string; blockId?: string}[];
  /** How long the deed took, once it is over. Absent while it is running. */
  ms?: number;
  /** What was handed over, shown so the claim can be checked rather than believed. */
  images?: string[];
}

export interface Turn {
  /**
   * The answer as far as it has been written. Each event carries everything
   * so far rather than a delta, so a redaction never meets a secret cut in
   * half by a chunk boundary.
   */
  draft?: string;
  tools?: ChatDraftTools;
  contextPages?: string[];
  learnedRead?:{key:string;read:import('./database-tool').ConfirmedRead;question:string};
  feedbackId?:string;
  feedback?:ChatFeedback;
  nextRows?:DatabaseQuery;
  clarificationFor?:{question:string;answer:string};
  steps?: ChatStep[];
  attachments?: ChatAttachment[];
  question: string;
  sources?: {id: string; title: string; blockId?: string; number: number}[];
  sent: string;
  command: string;
  label: string;
  answer: string;
  pending: boolean;
  error?: boolean;
  cancelled?: boolean;
  status?: string;
}
export interface Conversation {
  id: string;
  turns: Turn[];
  draft?: string;
  draftAttachments?: ChatAttachment[];
  draftTools?: ChatDraftTools;
}

const modes = [
  {id: 'side', label: 'Barre latérale', icon: PanelRight},
  {id: 'floating', label: 'Flottant', icon: PictureInPicture2},
  {id: 'full', label: 'Plein écran', icon: Maximize2},
] as const;


interface PanelProps {
  titleId: string;
  open: boolean;
  mode: PanelMode;
  onMode(mode: PanelMode): void;
  conversations: Conversation[];
  active: number;
  historyOpen: boolean;
  historyLabel(chat: Conversation): string;
  /** Set only while a further page of older conversations can be fetched. */
  moreChats?: string;
  loadingMore?: boolean;
  onLoadMore?(): void;
  onHistory(open: boolean): void;
  onSelect(index: number): void;
  onNew(): void;
  onSettings(): void;
  onCopyLink?: () => void;
  linkNotice: string;
  onClose(): void;
  composer: HTMLFormElement;
  providerHint?: string;
  canEdit: boolean;
  /** Whether a page is open behind the assistant: full screen opens on none */
  hasPage: boolean;
  onEdit(): void;
  onSend(question: string, pageAction?: boolean, attachments?: ChatAttachment[], origin?:Turn): void;
  onFeedback(turn:Turn,vote:ChatVote,reason?:FeedbackReason):void;
  onSource(id: string, blockId?: string): void;
}

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();

function HistoryMenu({conversations, active, historyLabel, onSelect, historyOpen, moreChats, loadingMore, onLoadMore, id}: Pick<PanelProps,
  'conversations' | 'active' | 'historyLabel' | 'onSelect' | 'historyOpen' | 'moreChats' | 'loadingMore' | 'onLoadMore'> & {id: string}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  useLayoutEffect(() => {
    if (historyOpen && input.current) {
      input.current.value = '';
      setQuery('');
      input.current.focus();
    }
  }, [historyOpen]);
  const needle = normalize(query.trim());
  const matches = !historyOpen ? [] : conversations.map((chat, index) => ({chat, index, label: historyLabel(chat)})).reverse()
    .filter(({chat, label}) => [label, chat.draft ?? '', ...chat.turns.flatMap(turn => [turn.question, turn.answer])]
      .some(text => normalize(text).includes(needle)));
  return <div id={id} hidden={!historyOpen} role="dialog" aria-label="Historique des conversations" data-blok-agent-menu="history"
    onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
      if (!buttons.length || event.nativeEvent.isComposing) return;
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (at === -1 && event.key === 'Enter') { event.preventDefault(); buttons[0].click(); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        buttons[event.key === 'ArrowDown' ? (at + 1) % buttons.length : (at <= 0 ? buttons.length : at) - 1].focus();
      }
    }}>
    <input ref={input} type="search" aria-label="Rechercher une conversation" placeholder="Rechercher une conversation"
      autoComplete="off" onInput={event => { const value = event.currentTarget.value; flushSync(() => setQuery(value)); }}/>
    <div data-blok-agent-history-list="">{matches.map(({chat, index, label}) =>
      <button type="button" key={chat.id} data-agent-chat-id={chat.id} aria-current={index === active || undefined}
        title={chat.turns[0]?.question || label} onClick={() => onSelect(index)}>
        <Icon icon={MessageCircle} size={15}/>
        <span>{label}</span>
      </button>)}
      {historyOpen && moreChats && !needle && <button type="button" data-blok-chat-load-more=""
        disabled={loadingMore} onClick={() => onLoadMore?.()}>
        <span>{loadingMore ? 'Chargement…' : 'Charger les conversations plus anciennes'}</span>
      </button>}</div>
    {!matches.length && !moreChats && <p role="status">Aucune conversation trouvée.</p>}
  </div>;
}

function PanelHeader(props: PanelProps) {
  const header = useRef<HTMLElement>(null);
  const historyId = props.titleId + '-history';
  const historyLabel = 'Historique : ' + props.historyLabel(props.conversations[props.active]);
  return <header ref={header} data-blok-agent-header="" onBlur={event => {
    const next = event.relatedTarget;
    if (props.historyOpen && next instanceof Element && !next.closest('[data-blok-agent-history],[data-blok-agent-menu="history"]')) props.onHistory(false);
  }}>
    <h2 className="blok-chat-sr-only" id={props.titleId}>Assistant IA</h2>
    <button type="button" data-blok-agent-history="" title={historyLabel} aria-label={historyLabel}
      aria-haspopup="dialog" aria-controls={historyId} aria-expanded={props.historyOpen}
      onClick={() => props.onHistory(!props.historyOpen)}>
      <img data-blok-agent-title-icon="" src={mascot} alt=""/>
      <span>{props.conversations[props.active].turns.length || props.conversations[props.active].draft
        ? props.historyLabel(props.conversations[props.active]) : 'Nouvelle discussion avec l’IA'}</span>
      <Icon icon={ChevronDown} size={14}/>
    </button>
    <button type="button" data-blok-agent-new="" aria-label="Nouvelle conversation" title="Commencer une nouvelle discussion"
      onClick={props.onNew}><Icon icon={MessageCirclePlus} size={18}/></button>
    {props.open && <Menu.Root modal={false}>
      <Menu.Trigger data-blok-chat-options="" aria-label="Options du chat" title="Options du chat"><Icon icon={Ellipsis} size={18}/></Menu.Trigger>
      <Menu.Portal container={header}><Menu.Positioner className="blok-chat-options-position" align="end" sideOffset={6}>
        <Menu.Popup className="blok-chat-options-menu" aria-label="Options du chat">
          {props.onCopyLink && <>
            <Menu.Item className="blok-chat-menu-item" onClick={props.onCopyLink}><Icon icon={Link2}/>Copier le lien</Menu.Item>
            <Menu.Separator className="blok-chat-menu-rule"/>
          </>}
          <Menu.Group aria-label="Affichage du chat">
            <Menu.RadioGroup value={props.mode} onValueChange={(mode: PanelMode) => props.onMode(mode)}>
              {modes.map(({id, label, icon}) => <Menu.RadioItem key={id} value={id} closeOnClick
                className="blok-chat-menu-item" data-blok-agent-mode-option={id}>
                <Icon icon={icon}/><span>{label}</span><Menu.RadioItemIndicator><Icon icon={Check} size={14}/></Menu.RadioItemIndicator>
              </Menu.RadioItem>)}
            </Menu.RadioGroup>
          </Menu.Group>
          <Menu.Separator className="blok-chat-menu-rule"/>
          <Menu.Item className="blok-chat-menu-item" onClick={props.onSettings}>
            <Icon icon={Settings2}/>Réglages
          </Menu.Item>
        </Menu.Popup>
      </Menu.Positioner></Menu.Portal>
    </Menu.Root>}
    <button type="button" aria-label="Réduire le chat" title="Réduire le chat" onClick={props.onClose}><Icon icon={Minus}/></button>
    {props.linkNotice && <span className="blok-chat-link-notice" role="status">{props.linkNotice}</span>}
    <HistoryMenu {...props} id={historyId}/>
  </header>;
}

function Suggestions({onSend, hasPage}: Pick<PanelProps, 'onSend' | 'hasPage'>) {
  return <div data-blok-chat-suggestions="" role="group" aria-label="Suggestions pour l’assistant">
    {quickActions(hasPage).map(({id, text, icon}) => <button key={id} type="button" data-blok-chat-suggestion={id}
      onClick={() => onSend(text, hasPage)}><Icon icon={icon}/><span>{text}</span><Icon icon={ArrowUpRight} size={14}/></button>)}
  </div>;
}

/**
 * A receipt thumbnail is 56×40 — enough to recognise a picture, far too small
 * to read one. Opening it is the whole point of showing it, so the full image
 * gets the screen until Escape or a click gives it back.
 */
function openImage(src: string): void {
  const previous = document.activeElement;
  const viewer = document.createElement('div');
  viewer.setAttribute('data-blok-chat-image-viewer', '');
  viewer.setAttribute('role', 'dialog');
  viewer.setAttribute('aria-modal', 'true');
  viewer.setAttribute('aria-label', 'Image agrandie');
  viewer.tabIndex = -1;
  const picture = document.createElement('img');
  picture.src = src;
  picture.alt = '';
  viewer.append(picture);
  const close = (): void => {
    viewer.remove();
    document.removeEventListener('keydown', onKey, true);
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };
  // Capture: the panel's own Escape handling would otherwise close the panel
  // behind the viewer, leaving the reader somewhere they did not ask to be.
  function onKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    event.preventDefault();
    close();
  }
  viewer.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(viewer);
  viewer.focus();
}

/**
 * A live phase ends in an ellipsis because it is still going. Once it is over
 * the ellipsis lies, so the row drops it and says how long it took instead.
 * French labels are noun phrases and do not conjugate, so this trailing mark
 * is where the tense actually lives.
 */
const stepLabel = (step: ChatStep): string =>
  step.ms === undefined ? step.label : step.label.replace(/[….]+$/, '');

/** Under a tenth of a second there is nothing to report but noise. */
const stepDuration = (step: ChatStep): React.ReactNode => {
  if (step.ms === undefined || step.ms < 100) return null;
  const seconds = step.ms / 1000;
  return <span data-blok-chat-step-ms="">{
    (seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds))).replace('.', ',')} s</span>;
};

function TurnActivity({turn, onSource}: Pick<PanelProps,'onSource'> & {turn: Turn}) {
  if (!turn.steps) return null;
  const summary = turn.pending ? turn.status : turn.cancelled ? 'Réponse arrêtée' : turn.error ? 'Activité interrompue' : 'Activité';
  return <details data-blok-chat-activity="" data-running={turn.pending ? '' : undefined}
    data-blok-agent-running={turn.pending ? '' : undefined}>
    <summary><span data-blok-chat-activity-text="" className={turn.pending ? 'shimmer' : undefined}
      aria-live="polite" aria-atomic="true">{summary}</span><Icon icon={ChevronDown} size={13}/></summary>
    <ol>{turn.steps.map((step, i) => <li key={i}>{stepLabel(step)}{stepDuration(step)}
      {!!step.images?.length && <div data-blok-chat-step-images="">{step.images.map((src, k) =>
        <button key={k} type="button" aria-label={`Agrandir l’image ${k + 1}`}
          onClick={() => openImage(src)}><img src={src} alt="" loading="lazy"/></button>)}</div>}
      {!!step.items?.length && <ul>{step.items.map((item, j) => <li key={j}>
        {item.id ? <button type="button" onClick={() => onSource(item.id!, item.blockId)}>{item.title}</button> : item.title}
      </li>)}</ul>}
    </li>)}</ol>
  </details>;
}

function FeedbackCase({turn}: {turn:Turn}) {
  const [block,setBlock]=useState('');
  const [absent,setAbsent]=useState(false);
  const [status,setStatus]=useState('');
  return <details data-blok-chat-case="">
    <summary>Préparer un cas de test</summary>
    <label><input type="checkbox" checked={absent} onChange={e=>{setAbsent(e.target.checked);setStatus('');}}/> Information absente</label>
    {!absent && <label>Bloc attendu <input value={block} onChange={e=>{setBlock(e.target.value);setStatus('');}}/></label>}
    <button type="button" disabled={!absent && !block.trim()} onClick={async()=>{
      try {
        await navigator.clipboard.writeText(JSON.stringify({question:turn.question,
          expectedBlockId:absent ? null : block.trim(),reason:turn.feedback?.reason,
          citedBlockIds:(turn.sources ?? []).flatMap(s=>s.blockId ? [s.blockId] : [])},null,2));
        setStatus('Cas copié');
      } catch {setStatus('Copie indisponible');}
    }}>Copier le cas</button>
    <span role="status">{status}</span>
  </details>;
}

/**
 * A copy with nothing to show for it reads as a copy that did not happen, so
 * the button answers where the press landed — a check for two seconds, no
 * banner elsewhere to go read. The failure is the one thing it cannot say
 * that way: a check would claim the opposite, so that one gets words.
 */
function CopyAnswer({answer}: {answer: string}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => () => clearTimeout(timer.current), []);
  const hold = (done: (value: boolean) => void): void => {
    done(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => done(false), 2000);
  };
  return <>
    <button type="button" data-blok-chat-copy="" data-blok-chat-copied={copied ? '' : undefined}
      aria-label={copied ? 'Copié' : 'Copier la réponse'} onClick={() => {
        // A second press while the check is up would copy the same text twice.
        if (copied) return;
        setFailed(false);
        void Promise.resolve(navigator.clipboard?.writeText(answer))
          .then(() => hold(setCopied))
          .catch(() => hold(setFailed));
      }}><Icon icon={copied ? Check : Copy} size={14}/></button>
    {failed && <span data-blok-chat-copy-failed="" role="status">Copie impossible</span>}
  </>;
}

function ChatTurn({turn, onSend, onSource,onFeedback}: Pick<PanelProps, 'onSend' | 'onSource' | 'onFeedback'> & {turn: Turn}) {
  return <div data-blok-agent-turn="">
    <article data-blok-chat-message="user" aria-label="Votre message"><div data-blok-chat-message-body="">{turn.question}</div>{!!turn.attachments?.length && <div data-blok-chat-images="">{turn.attachments.map((item,i) => <AttachmentPreview key={i} item={item}/>)}</div>}</article>
    <TurnActivity turn={turn} onSource={onSource}/>
    {turn.pending && !!turn.draft && <article data-blok-chat-message="assistant" aria-label="Réponse de l’assistant"
      aria-busy="true"><div data-blok-chat-message-body="">{turn.draft}</div></article>}
    {!turn.pending && !turn.cancelled && <article data-blok-chat-message={turn.error ? 'error' : 'assistant'} role={turn.error ? 'alert' : undefined}
          aria-label={turn.error ? 'Erreur de l’assistant' : 'Réponse de l’assistant'}>
          {!turn.error && turn.label && <div data-blok-chat-message-meta="">{turn.label}</div>}
          <div data-blok-chat-message-body="">{turn.answer}</div>
          {/* Narrowed to what the answer cited, above; a hit the model never
              stood on is not a reference, and naming one before it has read
              anything promises a source the answer may never keep. */}
          {!!turn.sources?.length && !turn.error && <div data-blok-answer-sources="" aria-label="Passages cités">{turn.sources.map(source =>
            <button key={source.number} type="button" onClick={() => onSource(source.id, source.blockId)}>
              <Icon icon={FileText} size={13}/>[{source.number}] {source.title || 'Page sans titre'}
            </button>)}</div>}
          <div data-blok-chat-message-actions="">{turn.error
            ? <button type="button" onClick={() => onSend(turn.question, false, turn.attachments, turn)}><Icon icon={RotateCcw}/>Réessayer</button>
            : <CopyAnswer answer={turn.answer}/>}
            {!turn.error && turn.feedbackId && <>{(['up','down'] as const).map(v=><button type="button" key={v}
              aria-label={v==='up' ? 'Réponse utile' : 'Réponse à corriger'} aria-pressed={turn.feedback?.vote===v}
              onClick={()=>onFeedback(turn,v)}><Icon icon={v==='up' ? ThumbsUp : ThumbsDown} size={14}/></button>)}</>}
            {turn.nextRows && <button type="button" onClick={()=>onSend('Suite',false,undefined,turn)}>Lignes suivantes</button>}
          </div>
          {turn.feedback?.vote==='down' && <>
            <div data-blok-chat-message-actions="" role="group" aria-label="Motif du retour">
              {(Object.keys(feedbackReasons) as FeedbackReason[]).map(reason=><button type="button" key={reason}
                aria-pressed={turn.feedback?.reason===reason} onClick={()=>onFeedback(turn,'down',reason)}>{feedbackReasons[reason]}</button>)}
            </div>
            {turn.feedback.reason && <FeedbackCase turn={turn}/>}
          </>}
          {turn.feedback?.correction && <small>Reformulation détectée</small>}
          {turn.feedback?.confirmation && <small>Confirmation détectée</small>}
        </article>}
  </div>;
}

function AssistantPanel(props: PanelProps) {
  const composerSlot = useRef<HTMLDivElement>(null);
  const chat = props.conversations[props.active];
  const last = chat.turns.at(-1);
  const fullWelcome = props.mode === 'full' && !last;
  // Keep Blok's shared composer, including the native host's input preferences and model menu.
  useLayoutEffect(() => {
    composerSlot.current!.append(props.composer);
    return () => props.composer.remove();
  }, [props.composer]);
  return <>
    <PanelHeader {...props}/>
    {last ? <MessageScroller.Provider key={chat.id} defaultScrollPosition="end" autoScroll>
      <MessageScroller.Root className="blok-chat-scroll">
        <MessageScroller.Viewport aria-label="Conversation" data-blok-agent-transcript="">
          <MessageScroller.Content>{chat.turns.map((turn, i) =>
            <MessageScroller.Item key={i} messageId={chat.id + '-' + i}>
              <ChatTurn turn={turn} onSend={props.onSend} onFeedback={props.onFeedback} onSource={props.onSource}/>
            </MessageScroller.Item>)}</MessageScroller.Content>
        </MessageScroller.Viewport>
        <MessageScroller.Button className="blok-chat-latest" direction="end" aria-label="Dernier message"
          title="Dernier message"><Icon icon={ArrowDown}/></MessageScroller.Button>
      </MessageScroller.Root>
    </MessageScroller.Provider> : <div data-blok-agent-transcript=""><div data-blok-agent-empty="">
            <span data-blok-agent-empty-mark="" aria-hidden="true"><img src={mascot} alt=""/></span>
            <p>Comment puis-je t’aider ?</p>
            {!fullWelcome && <Suggestions onSend={props.onSend} hasPage={props.hasPage}/>}
          </div></div>}
    <div data-blok-agent-composer="">
      <div ref={composerSlot} className="blok-chat-input-slot"/>
      {props.providerHint && <p data-blok-agent-providers-empty="">{props.providerHint}</p>}
      <div className="blok-chat-context-actions">
        <button type="button" data-blok-agent-edit-page="" hidden={!props.canEdit} onClick={props.onEdit}>Modifier la page avec OpenAI</button>
      </div>
    </div>
    <div data-blok-agent-suggestions="" hidden={!fullWelcome}>{fullWelcome && <Suggestions onSend={props.onSend} hasPage={props.hasPage}/>}</div>
  </>;
}

export function mountPanelView(host: HTMLElement) {
  const root = createRoot(host);
  return {
    update(props: PanelProps) { flushSync(() => root.render(<AssistantPanel {...props}/>)); },
    destroy() { root.unmount(); },
  };
}
