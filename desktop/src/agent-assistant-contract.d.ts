import type {ChatDatabases} from '../../src/shell/agent-chat/database-tool';
import type {ChatFeedback} from '../../src/shell/agent-chat/feedback';
import type {AgentModel} from '../../types/api';
import type {CliCommand,CliStatus} from '../../src/shell/agent-model';
export interface AgentAssistantOptions {
  editorSlot?: HTMLElement;
  databases?:ChatDatabases;
  recordFeedback?(id:string,value:ChatFeedback):void;
  acceptAttachments?: boolean;
  skills?: readonly {id:string; label:string; prompt:string}[];
  getSkills?(provider: string): readonly {id:string; label:string; prompt:string}[];
  supportsWebSearch?(providerId:string):boolean;
  approval?: {read(): 'always' | 'review'; write(mode: 'always' | 'review'): void};
  chatLinks?: ReturnType<typeof import('./chat-link').chatLinks>;
  onOpenChange?(open: boolean): void;
  workspaceSearch?: {
    readablePages?(ids: string[], signal: AbortSignal): Promise<string[]>;
    find(query: string, signal: AbortSignal): Promise<{id: string; title: string; excerpt: string; blockId?: string; contextPageIds?: string[]; match?: 'fuzzy'}[]>;
    open(id: string, blockId?: string): void;
  };
  editPage?: { available(): boolean; open(): void };
  getPageText(): string;
  /** Where the transcript survives a reload, in the `snapshot` shape. */
  chatHistory?: { read(cursor?: string): unknown[] | Promise<unknown[] | {chats: unknown[]; nextCursor?: string}>; write(chats: unknown[]): void };
  /** The open page's pictures, as data URLs, read only when the page is sent. */
  getPageImages?(signal: AbortSignal): Promise<string[]>;
  getPageLinkIds?(): string[];
  getPageTitle?(): string;
  openSettings(): void;
  inspectProvider?: (command:CliCommand,signal:AbortSignal)=>Promise<CliStatus>;
  modelFor?(providerId:string,onProgress:(status:string)=>void,webSearch?:boolean):AgentModel;
  providerSettingsKey?: string;
  preferredProvider?:()=>string|null;
  listProviders?:(signal:AbortSignal)=>Promise<{id:string;label:string}[]>;
  onProviderSelected?:(id:string)=>void;
}
export interface AgentAssistantHandle {
  searchableChats(): {id: string; title: string; excerpt: string}[];
  openChat(id: string): void;
  newChat(): void;
  refreshPageActions(): void;
  element:HTMLElement;editorSlot:HTMLElement;open():void;close():void;destroy():void;refreshProviders():Promise<void>;
}
export function mountAgentAssistant(options:AgentAssistantOptions):AgentAssistantHandle;
