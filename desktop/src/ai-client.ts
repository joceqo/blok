import {nativeEditorStream, negotiatedEditorResponse} from './editor-response-stream';
import { CloudClient } from './cloud/client';
import { nativeSessionAdapter } from './native-session';
import { workspaceKey, type WorkspaceRef } from './workspace-registry';

import { recordDeviceUsage, type UsageRow } from './ai-usage-store';

export type AiScope = 'personal' | 'workspace';
export interface AiCredential { configured: boolean; model: string }
export interface AiConfig {
  personal: AiCredential;
  workspace: AiCredential;
  effective: { source: AiScope | 'none'; model: string };
  canManageWorkspace: boolean;
  embeddingsEnabled?: boolean;
}
/** Who reads the workspace's pages for the search by meaning. */
export type SemanticProvider = 'off' | 'openai' | 'local';
export interface SemanticSearchState {
  provider: SemanticProvider;
  /** Whether this server ships the engine, and whether the model is installed. */
  local: { engine: boolean; model: boolean };
  index: { pages: number; done: number };
}
export interface AiMessage { role: 'user' | 'assistant'; content: string | ({type:'input_text';text:string} | {type:'input_image';image_url:string})[] }
export interface AiResponse { text: string; model: string; source?: AiScope; total_tokens?: number; usage?:unknown; service_tier?:string }
export interface AiClient {
  available: boolean;
  usage?(end: string, days: number, signal: AbortSignal): Promise<{rows: Omit<UsageRow,'provider'>[]; index?:{enabled:boolean;pages:number;processed:number;passages:number}}>;
  embeddings?(signal?: AbortSignal): Promise<SemanticSearchState>;
  setEmbeddingProvider?(provider: SemanticProvider): Promise<unknown>;
  config(signal?: AbortSignal): Promise<AiConfig>;
  save(scope: AiScope, value: {apiKey?: string; model?: string}): Promise<unknown>;
  remove(scope: AiScope): Promise<unknown>;
  models(scope?: AiScope, signal?: AbortSignal): Promise<{models: {id: string}[]}>;
  editorStream?(request: Record<string, unknown>, signal: AbortSignal): Promise<Response>;
  editorRespond(request: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  respond(value: {model: string; system: string; messages: AiMessage[]}, signal: AbortSignal): Promise<AiResponse>;
}
type Bridge = {invoke(command: string, args?: Record<string, unknown>): Promise<unknown>};
export const nativeBridge = (): Bridge | undefined => (window as Window & {__TAURI_INTERNALS__?: Bridge}).__TAURI_INTERNALS__;
export const aiChanged = (): void => { window.dispatchEvent(new Event('blok:ai-settings-changed')); };
export const chatApproval = (ref: WorkspaceRef) => {
  const key = 'blok:ai:approval:' + workspaceKey(ref);
  return {
    read: (): 'always' | 'review' => localStorage.getItem(key) === 'always' ? 'always' : 'review',
    write: (mode: 'always' | 'review'): void => localStorage.setItem(key, mode),
  };
};
export const selectionKey = (ref: WorkspaceRef): string => `blok:ai:selection:${workspaceKey(ref)}`;
export function createAiClient(ref: WorkspaceRef): AiClient {
  const native = nativeBridge();
  if (ref.kind === 'remote') {
    const client = new CloudClient({origin: ref.server, ...(native ? {sessionAdapter: nativeSessionAdapter(ref.server)} : {})});
    const path = `/api/workspaces/${encodeURIComponent(ref.workspaceId)}/ai`;
    return {
      available: true,
      usage: (end,days,signal) => client.request(path+'/usage?'+new URLSearchParams({end,days:String(days)}),{signal}),
      embeddings: signal => client.request(path+'/embeddings', {signal}),
      setEmbeddingProvider: provider => client.request(path+'/embeddings', {method:'PUT', body:JSON.stringify({provider})}),
      config: (signal) => client.request(path, {signal}),
      save: (scope, value) => client.request(`${path}/credentials`, {method:'PUT', body: JSON.stringify({scope, ...value})}),
      remove: (scope) => client.request(`${path}/credentials?scope=${scope}`, {method:'DELETE'}),
      models: (scope, signal) => client.request(`${path}/models${scope ? `?scope=${scope}` : ''}`, {signal}),
      editorStream: async (request, signal) => negotiatedEditorResponse(await client.requestResponse(path+'/editor-respond', {
        method:'POST', headers:{Accept:'text/event-stream'}, body:JSON.stringify({...request,stream:false}), signal,
      })),
      editorRespond: (request, signal) => client.request(`${path}/editor-respond`, {method: 'POST', body: JSON.stringify(request), signal}),
      respond: (value, signal) => client.request(`${path}/respond`, {method:'POST', body:JSON.stringify(value), signal}),
    };
  }
  const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    if (!native) throw new Error('Ouvrez un espace en ligne ou utilisez l’application Blok pour configurer OpenAI.');
    return await native.invoke(command, args) as T;
  };
  const invokeRun = async <T>(command: string, args: Record<string, unknown>, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    const runId = crypto.randomUUID();
    const cancel = (): void => { void invoke('ai_local_cancel', {runId}).catch(() => undefined); };
    signal.addEventListener('abort', cancel, {once: true});
    try {
      const result = await invoke<T>(command, {...args, runId});
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  };
  return {
    available: !!native,
    config: async () => {
      const personal = await invoke<AiCredential>('ai_local_status');
      return {personal, workspace:{configured:false, model:''}, effective:{source:personal.configured ? 'personal' : 'none', model:personal.model}, canManageWorkspace:false};
    },
    save: (scope, value) => scope === 'personal' ? invoke('ai_local_save', value) : Promise.reject(new Error('Un espace local ne possède pas de clé partagée.')),
    remove: (scope) => scope === 'personal' ? invoke('ai_local_delete') : Promise.reject(new Error('Un espace local ne possède pas de clé partagée.')),
    models: (scope) => scope !== 'workspace' ? invoke('ai_local_models') : Promise.reject(new Error('Un espace local ne possède pas de clé partagée.')),
    editorStream: async (request, signal) => nativeEditorStream(
      (channel,runSignal) => invokeRun('ai_local_editor_respond',{request:{...request,stream:false},channel},runSignal), signal,
      async out => {await recordDeviceUsage(ref,'edit','openai',out.usage,String(out.model ?? request.model),typeof out.service_tier === 'string' ? out.service_tier : undefined);}
    ),
    editorRespond: async (request, signal) => {
      const result = await invokeRun<{usage?:unknown;model?:string;service_tier?:string}>('ai_local_editor_respond', {request}, signal);
      await recordDeviceUsage(ref,'edit','openai',result.usage,result.model ?? String(request.model ?? ''),result.service_tier);
      return result;
    },
    respond: async (value, signal) => {
      const result = await invokeRun<AiResponse>('ai_local_respond', value, signal);
      await recordDeviceUsage(ref,'chat','openai',result.usage ?? result.total_tokens,result.model,result.service_tier);
      return result;
    },
  };
}
