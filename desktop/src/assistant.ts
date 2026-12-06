import { recordDeviceUsage } from './ai-usage-store';
import {shellText, shellI18n} from './shell-i18n';
import {skillsFor, SKILL_LANGUAGE} from '../../src/shared/skills';
import { createAiClient, chatApproval, nativeBridge, selectionKey } from './ai-client';
import { workspaceKey, type WorkspaceRef } from './workspace-registry';
import { readSkillInventory, selectedSkillPrompts, type SkillInventory } from './library-skill-files';
import { readLocalSkillMode, readSkillSelection, skillSelectionKey } from './library-skill-preferences';
import type { AgentModel, AgentModelContentBlock } from '../../types/api';
import type { CliCommand, CliStatus } from '../../src/shell/agent-model';
import { Channel } from '@tauri-apps/api/core';
import blokMascot from '../../docs/public/logo-no-sign.png';
import type { AgentUsage } from './agent-usage';

export type Provider = CliCommand;

export interface ProviderStatus {
  provider: Provider;
  installed: boolean;
  connected: boolean;
  version: string;
}

const KEY = 'blok:desktop:ai-provider';

type NativeWindow = Window & {
  __TAURI_INTERNALS__?: { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
};

function bridge(): NativeWindow['__TAURI_INTERNALS__'] {
  return (window as NativeWindow).__TAURI_INTERNALS__;
}

export function selectedProvider(): Provider {
  return localStorage.getItem(KEY) === 'claude' ? 'claude' : 'codex';
}

export function setProvider(provider: Provider): void {
  localStorage.setItem(KEY, provider);
}

/**
 * What the local agent service says is left of the subscription. The service
 * runs where the user is signed in, so this is the only place the answer
 * exists — the shell cannot read `auth.json` for itself.
 */
export async function agentUsage(): Promise<AgentUsage | undefined> {
  const native = bridge();
  if (!native) return undefined;
  try {
    const origin = await native.invoke('embedded_agent_origin') as string;
    if (!origin) return undefined;
    const response = await fetch(new URL('/limits', origin), { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return undefined;
    return await response.json() as AgentUsage;
  } catch { return undefined; }
}

/** Every provider the local service can speak for, each with its own account. */
export async function agentProviderUsage(): Promise<(AgentUsage & { provider: string })[]> {
  const native = bridge();
  if (!native) return [];
  try {
    const origin = await native.invoke('embedded_agent_origin') as string;
    if (!origin) return [];
    const response = await fetch(new URL('/providers', origin), { signal: AbortSignal.timeout(12000) });
    if (!response.ok) return [];
    return await response.json() as (AgentUsage & { provider: string })[];
  } catch { return []; }
}

export async function providerStatus(provider: Provider): Promise<ProviderStatus> {
  const native = bridge();
  if (!native) return { provider, installed: false, connected: false, version: '' };
  return await native.invoke('agent_provider_status', { provider }) as ProviderStatus;
}

export async function inspectNativeProvider(command: CliCommand, signal: AbortSignal): Promise<CliStatus> {
  if (signal.aborted) throw signal.reason;
  try {
    const status = await providerStatus(command);
    return { command, installed: status.installed, connected: status.connected, version: status.version };
  } catch {
    return { command, installed: false, connected: false, version: '' };
  }
}

type AgentPhase = 'checking' | 'starting' | 'thinking' | 'responding' | 'web_search' | 'command' | 'tool';

/**
 * The same moment, reported again: connecting, preparing, thinking, writing.
 * They belong in the live line. What is left — a web search, a command, a tool
 * call — is something the turn DID, and earns a row in the record.
 */
const BEATS = new Set<AgentPhase>(['checking', 'starting', 'thinking', 'responding']);

const phaseLabel = (provider: Provider, phase: AgentPhase): string => {
  const name = provider === 'codex' ? 'Codex' : 'Claude Code';

  if (phase === 'checking') return `Connexion à ${name}…`;
  if (phase === 'starting') return 'Préparation de la requête…';
  if (phase === 'thinking') return 'Réflexion en cours…';
  if (phase === 'web_search') return 'Recherche sur le Web…';
  if (phase === 'command') return 'Exécution d’une commande…';
  if (phase === 'tool') return 'Appel d’un outil…';
  return `${name} rédige sa réponse…`;
};

export async function askAssistant(provider: Provider, question: string, pageText: string, onProgress?: (status: string, kind?: 'deed' | 'beat') => void, signal?: AbortSignal, workspace?: WorkspaceRef, images?: string[], webSearch = false, onDraft?: (text: string) => void): Promise<string> {
  const native = bridge();
  if (!native) throw new Error('L’assistant IA est disponible dans l’app Blok pour macOS.');
  if (signal?.aborted) throw signal.reason;
  const runId = crypto.randomUUID();
  const progress = new Channel<{ phase: AgentPhase }>();
  const cancel = (): void => { void native.invoke('agent_cancel', { runId }).catch(() => undefined); };

  progress.onmessage = (event) => onProgress?.(phaseLabel(provider, event.phase), BEATS.has(event.phase) ? 'beat' : 'deed');
  // Opened only when someone is watching: with no reader, the whole answer
  // would cross the bridge again on every update for nothing.
  let draft: Channel<{ text: string }> | undefined;
  if (onDraft) {
    const reader = onDraft;
    draft = new Channel<{ text: string }>();
    draft.onmessage = (event) => reader(event.text);
  }
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await native.invoke('agent_ask', { provider, question, pageText, ...(images?.length ? {images} : {}), ...(webSearch && {webSearch}), runId, onProgress: progress, ...(draft ? {onDraft: draft} : {}) }) as string | {text:string;usage?:unknown};
    if (workspace && !signal?.aborted) await recordDeviceUsage(workspace,'chat',provider,typeof result==='string' ? undefined : result.usage);
    return typeof result==='string' ? result : result.text;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

const plain = (content: string | AgentModelContentBlock[]): string =>
  typeof content === 'string' ? content : content.map((block) => block.type === 'text' && typeof block.text === 'string' ? block.text : '').join('\n');

export const nativeAgentModel = (provider: Provider, onProgress?: (status: string, kind?: 'deed' | 'beat') => void, workspace?:WorkspaceRef, webSearch = false): AgentModel => async (request) => {
  if (request.signal.aborted) throw request.signal.reason;
  const history = request.messages.slice(-9).map((message) => `${message.role}: ${plain(message.content)}`).join('\n\n');
  const prompt = `${request.system}\n\n${history}`.slice(-100_000);
  const onStream = request.onStream;
  const answer = await askAssistant(provider, prompt, '', onProgress, request.signal, workspace, request.images, webSearch,
    onStream && ((text) => onStream({type:'text', text})));
  if (request.signal.aborted) throw request.signal.reason;
  return { content: [{ type: 'text', text: answer }], stop_reason: 'end_turn' };
};

export function createAssistantButton(onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('data-desktop-ai-button', '');
  button.setAttribute('aria-label', shellText("Ouvrir l’assistant IA"));
  button.setAttribute('title', shellText("Assistant IA"));
  const mascot = document.createElement('img');
  mascot.src = blokMascot;
  mascot.alt = '';
  button.append(mascot);
  button.addEventListener('click', onClick);
  return button;
}

/**
 * Views the workspace shows instead of a page. The assistant asks about the
 * page it is on, so there is nothing for it to open onto in any of them.
 */
const PAGELESS_VIEWS = ['data-calendar-mode', 'data-library-mode'];

/**
 * Keeps the floating launcher in step with the panel, and with the view the
 * workspace is showing: it is offered on a page, and nowhere else.
 */
export function bindAssistantButton(
  button: HTMLButtonElement,
  panel: HTMLElement,
  shell?: HTMLElement,
): MutationObserver {
  const onAPage = (): boolean =>
    !shell || !PAGELESS_VIEWS.some(view => shell.hasAttribute(view));
  const sync = (): void => {
    const expanded = !panel.hidden;
    button.toggleAttribute('hidden', expanded || !onAPage());
    button.setAttribute('aria-expanded', String(expanded));
    button.setAttribute('aria-label', expanded ? shellText("Fermer l’assistant IA") : shellText("Ouvrir l’assistant IA"));
    button.setAttribute('title', expanded ? shellText("Fermer l’assistant IA") : shellText("Assistant IA"));
  };
  const observer = new MutationObserver(sync);
  observer.observe(panel, { attributes: true, attributeFilter: ['hidden', 'data-blok-agent-mode'] });
  if (shell) observer.observe(shell, { attributes: true, attributeFilter: PAGELESS_VIEWS });
  sync();
  return observer;
}

/** Cloud and local OpenAI share the same assistant surface as native CLI tools. */
export function createWorkspaceAssistant(ref: WorkspaceRef) {
  const client = createAiClient(ref);
  const key = selectionKey(ref);
  const localSelection = skillSelectionKey(workspaceKey(ref));
  let localInventory: SkillInventory | undefined;
  const builtInSkills = skillsFor('caret').map(({skill}) => ({
    id:skill.id, label:shellI18n.t(`assistant.action.${skill.id}`),
    prompt:[skill.prompts.caret, 'Return the result in the chat.', SKILL_LANGUAGE].join(' '),
  }));
  let fallback: string | null = null;
  let automatic: string | null = null;
  return {
    acceptAttachments: true,
    providerSettingsKey: key,
    approval: chatApproval(ref),
    supportsWebSearch: (id: string) => !!nativeBridge() && (id === 'codex' || id === 'claude'),
    getSkills(provider: string) {
      const mode = readLocalSkillMode();
      if (!localInventory || mode === 'paused' || (provider !== 'codex' && provider !== 'claude')) return builtInSkills;
      const selection = mode === 'all' ? new Set(localInventory.skills.map(skill => skill.id)) : readSkillSelection(localSelection);
      return [...builtInSkills, ...selectedSkillPrompts(localInventory, selection)];
    },
    async listProviders(signal: AbortSignal): Promise<{id:string;label:string}[]> {
      const result: {id:string;label:string}[] = [];
      let configFailure: unknown;
      let defaultOpenAI: string | null = null;
      if (client.available) {
        try {
          const config = await client.config(signal);
          if(config.effective.source !== 'none' && config.effective.model) {
            const modelIds = [config.effective.model];
            // Honour a specific model saved by the former composer picker.
            const stored = localStorage.getItem(key);
            if (stored?.startsWith('openai:') && stored !== 'openai:' + config.effective.model) {
              const previous = stored.slice('openai:'.length);
              const catalog = await client.models(undefined, signal).catch(() => ({models: []}));
              if (catalog.models.some(model => model.id === previous)) modelIds.push(previous);
            }
            const scope=config.effective.source === 'personal' ? 'clé personnelle' : 'clé du workspace';
            result.push(...modelIds.map(model=>({id:`openai:${model}`,label:shellText("OpenAI · {v0} · {v1}", {v0: model, v1: scope})})));
            defaultOpenAI = 'openai:' + config.effective.model;
          }
        } catch(error) { configFailure=error; }
      }
      if(nativeBridge()) {
        const [statuses, inventory] = await Promise.all([
          Promise.all((['codex','claude'] as const).map(provider=>inspectNativeProvider(provider,signal))),
          readSkillInventory(signal).catch(() => undefined),
        ]);
        signal.throwIfAborted();
        localInventory = inventory;
        for(const status of statuses) if(status.connected) result.push({id:status.command,label:status.command === 'codex' ? shellText("Codex · sur ce Mac") : shellText("Claude Code · sur ce Mac")});
      }
      signal.throwIfAborted();
      if(configFailure && result.length === 0) throw configFailure;
      fallback = defaultOpenAI;
      automatic = defaultOpenAI ?? result.find(item => item.id === selectedProvider())?.id ?? result[0]?.id ?? null;
      return result;
    },
    preferredProvider: (): string | null => {
      const stored = localStorage.getItem(key);
      if (stored === 'openai') return fallback ?? 'openai';
      return !stored || stored === 'auto' ? automatic : stored;
    },
    onProviderSelected: (id: string): void => { localStorage.setItem(key,id); },
    modelFor: (id: string, onProgress: (status:string, kind?:'deed'|'beat')=>void, webSearch = false): AgentModel => {
      if(id === 'codex' || id === 'claude') return nativeAgentModel(id,onProgress,ref,webSearch);
      return async(request)=>{
        if(!id.startsWith('openai:')) throw new Error('Fournisseur indisponible.');
        const model=id.slice('openai:'.length);
        onProgress(`En attente de la réponse de ${model}…`, 'beat');
        const recent = request.messages.slice(-20);
        const messages = recent.map((message, index) => {
          const text = plain(message.content);
          const content = index === recent.length - 1 && message.role === 'user' && request.images?.length
            ? [{type:'input_text' as const, text}, ...request.images.map(image_url => ({type:'input_image' as const, image_url}))]
            : text;
          return {role:message.role, content};
        });
        const result = await client.respond({model, system:request.system, messages}, request.signal);
        request.signal.throwIfAborted();
        return {content:[{type:'text',text:result.text}],stop_reason:'end_turn'};
      };
    },
  };
}
