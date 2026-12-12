import {afterEach,describe,expect,it,vi} from 'vitest';
import {mountAiSettings} from './ai-settings';
import {selectionKey, type AiClient,type AiConfig} from './ai-client';
import type {RemoteWorkspace} from './workspace-registry';
const ref:RemoteWorkspace={kind:'remote',id:'r',name:'Team',server:'https://example.org',accountId:'a',workspaceId:'team',role:'admin'};
const base:AiConfig={personal:{configured:true,model:'gpt-personal'},workspace:{configured:true,model:'gpt-team'},effective:{source:'personal',model:'gpt-personal'},canManageWorkspace:true};
const cleanup:Array<()=>void>=[];
afterEach(()=>{cleanup.splice(0).forEach(fn=>fn());document.body.replaceChildren();localStorage.clear();vi.restoreAllMocks();});
function mount(config:AiConfig=base,patch:Partial<AiClient>={}) {
 const client:AiClient={available:true,config:vi.fn(async()=>config),save:vi.fn(async()=>undefined),remove:vi.fn(async()=>undefined),models:vi.fn(async()=>({models:[{id:'gpt-personal'},{id:'gpt-new'},{id:'gpt-team'}]})),respond:vi.fn(),editorRespond:vi.fn(),...patch};
 const container=document.createElement('div');document.body.append(container);const handle=mountAiSettings(container,ref,client);cleanup.push(()=>handle.destroy());return {client,container,handle};
}
async function ready(container:HTMLElement){await vi.waitFor(()=>expect(container.querySelector('[data-ai-scope=personal]')).not.toBeNull());}
describe('OpenAI credential settings',()=>{
 it('persists the chat provider for the workspace and notifies open conversations', async () => {
  const {container}=mount();
  const choice=container.querySelector<HTMLButtonElement>('button[aria-label="Fournisseur des discussions"]')!;
  expect(choice.textContent).toContain('Automatique');
  const changed=vi.fn();
  window.addEventListener('blok:ai-settings-changed',changed,{once:true});
  choice.click();
  document.querySelector<HTMLElement>('[data-blok-item-name=openai]')!.click();
  expect(localStorage.getItem(selectionKey(ref))).toBe('openai');
  expect(changed).toHaveBeenCalledOnce();
  expect(mount().container.querySelector('button[aria-label="Fournisseur des discussions"]')?.textContent).toContain('OpenAI');
 });
 it('shows personal priority and workspace controls only for administrators',async()=>{
  const {container}=mount();await ready(container);expect(container.querySelector('[data-ai-effective]')?.textContent).toContain('Clé personnelle');expect(container.querySelector('[data-ai-scope=workspace]')).not.toBeNull();
  const member=mount({...base,canManageWorkspace:false});await ready(member.container);expect(member.container.querySelector('[data-ai-scope=workspace]')).toBeNull();expect(member.container.textContent).toContain('Gérée par un administrateur');
 });
 it('saves a model with no API key, preserving the stored credential',async()=>{
  const {container,client}=mount();await ready(container);await vi.waitFor(()=>expect(container.querySelector('[data-ai-scope=personal] [data-desktop-choice]')).not.toBeNull());
  container.querySelector<HTMLButtonElement>('[data-ai-scope=personal] [data-desktop-choice]')!.click();document.querySelector<HTMLElement>('[data-blok-item-name=gpt-new]')!.click();
  await vi.waitFor(()=>expect(client.save).toHaveBeenCalledWith('personal',{model:'gpt-new'}));expect(JSON.stringify(vi.mocked(client.save).mock.calls)).not.toContain('apiKey');
 });
 it('never repaints or persists a submitted API key and clears the input on success',async()=>{
  const {container,client}=mount();await ready(container);const input=container.querySelector<HTMLInputElement>('[data-ai-scope=personal] input[type=password]')!;input.value='private-secret';input.dispatchEvent(new Event('input'));
  expect(container.innerHTML).not.toContain('private-secret');container.querySelector('[data-ai-scope=personal] form')!.dispatchEvent(new Event('submit',{cancelable:true,bubbles:true}));
  await vi.waitFor(()=>expect(client.save).toHaveBeenCalledWith('personal',{apiKey:'private-secret'}));await vi.waitFor(()=>expect(input.value).toBe(''));
  expect(container.innerHTML).not.toContain('private-secret');expect(JSON.stringify(localStorage)).not.toContain('private-secret');
 });
 it('refreshes effective workspace fallback after removing a personal key',async()=>{
  const fallback={...base,personal:{configured:false,model:''},effective:{source:'workspace' as const,model:'gpt-team'}};
  const config=vi.fn().mockResolvedValueOnce(base).mockResolvedValue(fallback);const {container,client}=mount(base,{config});await ready(container);
  [...container.querySelectorAll<HTMLButtonElement>('[data-ai-scope=personal] button')].find(button=>button.textContent==='Retirer la clé')!.click();
  await vi.waitFor(()=>expect(client.remove).toHaveBeenCalledWith('personal'));await vi.waitFor(()=>expect(container.querySelector('[data-ai-effective]')?.textContent).toContain('Clé du workspace'));
 });
 it('aborts discovery and ignores late rendering after destruction',async()=>{
  let resolve!:(value:AiConfig)=>void;const config=vi.fn((signal?:AbortSignal)=>new Promise<AiConfig>(done=>{resolve=done;expect(signal).toBeInstanceOf(AbortSignal);}));
  const {container,handle}=mount(base,{config});const before=container.innerHTML;handle.destroy();resolve(base);await Promise.resolve();await Promise.resolve();expect(container.innerHTML).toBe(before);expect(config.mock.calls[0]![0]?.aborted).toBe(true);
 });
 it('does not start another config request after a save completes on a destroyed panel',async()=>{
  let finish!:()=>void;const save=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));const {container,handle,client}=mount(base,{save});await ready(container);
  const input=container.querySelector<HTMLInputElement>('input[type=password]')!;input.value='private-secret';container.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true}));handle.destroy();const before=container.textContent;finish();await Promise.resolve();await Promise.resolve();await Promise.resolve();
  expect(client.config).toHaveBeenCalledOnce();expect(container.textContent).toBe(before);expect(input.value).toBe('');
 });
 it('shows asynchronous discovery failures without exposing credential values',async()=>{
  const {container}=mount(base,{config:vi.fn(async()=>{throw new Error('Session expirée');})});await vi.waitFor(()=>expect(container.textContent).toContain('Session expirée'));expect(container.querySelector('input')).toBeNull();expect([...container.querySelectorAll('button')].some(button=>button.textContent==='Réessayer')).toBe(true);
 });
});

it('runs the local Mac trial only on request, independently of OpenAI, and distinguishes missing evidence', async () => {
 const invoke=vi.fn(async(command:string) => {
   if (command === 'local_embedding_models') return {state:'ready',engine:true,installed:{harrier:true,qwen:true}};
   if (command !== 'test_local_embeddings') return {connected:false};
   return {dimension:640,elapsedMs:45,matches:[
     {question:'Comment être remboursé ?',found:'Frais',expected:'Frais',similarity:0.8},
     {question:'Quelle indemnité ?',found:'Départ',expected:null,similarity:0.75},
   ]};
 });
 vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
 vi.stubGlobal('__TAURI_INTERNALS__',{invoke});
 try {
   const {container,client}=mount(base,{available:false});
   const trial=container.querySelector<HTMLElement>('[data-ai-local-embeddings]')!;
   const run=trial.querySelector('button')!;
   expect(invoke.mock.calls.some(([command])=>command==='test_local_embeddings')).toBe(false);
   await vi.waitFor(()=>expect(run.disabled).toBe(false));
   run.click();
   await vi.waitFor(()=>expect(trial.textContent).toContain('1/1'));
   expect(trial.textContent).toContain('Réponse absente des quatre passages.');
   expect(invoke).toHaveBeenCalledWith('test_local_embeddings', {model:'harrier'});
   expect(client.setEmbeddingProvider).toBeUndefined();
   expect(client.respond).not.toHaveBeenCalled();
   expect(client.config).not.toHaveBeenCalled();
   expect(run.disabled).toBe(false);
 } finally {vi.unstubAllGlobals();}
});

it('replays a candidate on demand and breaks down ranking gains, losses and cache hits', async () => {
 const score = {correct:24, top3:27, indexing:{computed:0,ms:4,tokens:null}};
 const invoke = vi.fn(async (cmd:string) => cmd === 'local_embedding_models' ? {state:'ready',engine:true,installed:{harrier:true,qwen:true}} : cmd === 'compare_embedding_profiles' ? {
   baseline:score, candidate:{...score, correct:25, top3:30}, labelled:30, absent:5,
   deltaPoints:100/30, gained:['Où chercher le colis ?'], lost:['Où ranger le vélo ?'],
 } : {connected:false});
 vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
 vi.stubGlobal('__TAURI_INTERNALS__',{invoke});
 try {
   const {container} = mount(base,{available:false});
   const trial = container.querySelector<HTMLElement>('[data-ai-local-embeddings]')!;
   expect(invoke.mock.calls.some(([cmd])=>cmd==='compare_embedding_profiles')).toBe(false);
   const compare = Array.from(trial.querySelectorAll('button')).find(b=>b.textContent==='Qwen → Harrier')!;
   await vi.waitFor(()=>expect(compare.disabled).toBe(false));
   compare.click();
   await vi.waitFor(()=>expect(trial.textContent).toContain('25/30'));
   for (const detail of ['24/30','27/30','5 questions','Index réutilisé','Où chercher le colis ?','Où ranger le vélo ?'])
     expect(trial.textContent).toContain(detail);
   expect(invoke).toHaveBeenCalledWith('compare_embedding_profiles',{candidate:'harrier'});
 } finally {vi.unstubAllGlobals();}
});

it.each(['busy','unsupported','ready'])('only offers a model download on an eligible Mac (%s)', async state => {
 let installed = false;
 const invoke = vi.fn(async (cmd:string, args?:Record<string,unknown>) => {
   if (cmd !== 'local_embedding_models') return {connected:false};
   if (args?.install === 'harrier') installed = true;
   return {state,engine:true,installed:{harrier:installed,qwen:false}};
 });
 vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
 vi.stubGlobal('__TAURI_INTERNALS__',{invoke});
 try {
   const {container} = mount(base,{available:false});
   const control = container.querySelector<HTMLButtonElement>('[data-ai-local-embeddings] button')!;
   await vi.waitFor(()=>expect(control.textContent).toContain('Télécharger Harrier'));
   expect(control.disabled).toBe(state !== 'ready');
   expect(installed).toBe(false);
   control.click();
   if (state === 'ready') {
     await vi.waitFor(()=>expect(control.textContent).toBe('Harrier 0,6B'));
     expect(installed).toBe(true);
   } else expect(installed).toBe(false);
   expect(invoke.mock.calls.some(([name])=>name==='test_local_embeddings')).toBe(false);
 } finally {vi.unstubAllGlobals();}
});

describe('search by meaning',()=>{
 const state=(patch:Record<string,unknown>={})=>({provider:'off' as const,local:{engine:true,model:true},index:{pages:40,done:0},...patch});
 const withSearch={...base,embeddingsEnabled:false};
 async function section(container:HTMLElement){
  await vi.waitFor(()=>expect(container.querySelector('[data-ai-semantic-search] [data-desktop-choice]')).not.toBeNull());
  return container.querySelector<HTMLElement>('[data-ai-semantic-search]')!;
 }
 const disabled=(name:string)=>document.querySelector(`[data-blok-item-name=${name}]`)?.outerHTML ?? '';
 it('offers off, OpenAI and this Mac, saying what leaves the Mac and what it costs in memory',async()=>{
  const {container,client}=mount(withSearch,{embeddings:vi.fn(async()=>state()),setEmbeddingProvider:vi.fn(async()=>undefined)});
  const area=await section(container);
  const choice=area.querySelector<HTMLButtonElement>('[data-desktop-choice]')!;
  expect(choice.textContent).toContain('Désactivée');
  choice.click();
  expect(document.querySelector('[data-blok-item-name=openai]')?.textContent).toContain('sauf les pages privées');
  expect(document.querySelector('[data-blok-item-name=local]')?.textContent).toContain('1 Go');
  document.querySelector<HTMLElement>('[data-blok-item-name=local]')!.click();
  await vi.waitFor(()=>expect(client.setEmbeddingProvider).toHaveBeenCalledWith('local'));
 });
 it('shows how many pages the index has read, and that private pages are never read',async()=>{
  const {container}=mount(withSearch,{embeddings:vi.fn(async()=>state({provider:'local',index:{pages:40,done:12}})),setEmbeddingProvider:vi.fn()});
  const area=await section(container);
  await vi.waitFor(()=>expect(area.textContent).toContain('12 / 40'));
  expect(area.textContent).toContain('pages privées');
 });
 it('cannot pick OpenAI without a shared key nor this Mac without the engine',async()=>{
  const {container,client}=mount({...withSearch,workspace:{configured:false,model:''}},{embeddings:vi.fn(async()=>state({local:{engine:false,model:false}})),setEmbeddingProvider:vi.fn()});
  const area=await section(container);
  area.querySelector<HTMLButtonElement>('[data-desktop-choice]')!.click();
  expect(disabled('openai')).toMatch(/disabled/);
  expect(disabled('local')).toMatch(/disabled/);
  document.querySelector<HTMLElement>('[data-blok-item-name=local]')!.click();
  expect(client.setEmbeddingProvider).not.toHaveBeenCalled();
 });
 it('installs the model on this Mac before switching to it',async()=>{
  const invoke=vi.fn(async(command:string)=>command==='local_embedding_models' ? {state:'ready',engine:true,installed:{harrier:false,qwen:true}} : {connected:false});
  vi.stubGlobal('__TAURI_INTERNALS__',{invoke});
  try {
   const embeddings=vi.fn().mockResolvedValueOnce(state({local:{engine:true,model:false}})).mockResolvedValue(state({provider:'local'}));
   const {container,client}=mount(withSearch,{embeddings,setEmbeddingProvider:vi.fn(async()=>undefined)});
   const area=await section(container);
   area.querySelector<HTMLButtonElement>('[data-desktop-choice]')!.click();
   expect(document.querySelector('[data-blok-item-name=local]')?.textContent).toContain('639 Mo');
   document.querySelector<HTMLElement>('[data-blok-item-name=local]')!.click();
   await vi.waitFor(()=>expect(client.setEmbeddingProvider).toHaveBeenCalledWith('local'));
   expect(invoke).toHaveBeenCalledWith('local_embedding_models',{install:'qwen'});
  } finally {vi.unstubAllGlobals();}
 });
});
