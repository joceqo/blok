import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mountAgentAssistant,type AgentAssistantHandle} from '../../../src/shell/agent-assistant';
import type {AgentModel} from '../../../types/api';
const cli=vi.hoisted(()=>({inspect:vi.fn(),model:vi.fn()}));
vi.mock('../../../src/shell/agent-model',async(importOriginal)=>({...await importOriginal<typeof import('../../../src/shell/agent-model')>(),inspectCli:cli.inspect,createCliAgentModel:cli.model}));
const mounted: AgentAssistantHandle[]=[];
beforeEach(()=>{vi.clearAllMocks();localStorage.clear();cli.inspect.mockImplementation(async(command)=>({command,installed:true,connected:true,version:'1'}));cli.model.mockReturnValue(async()=>({content:[{type:'text',text:'CLI answer'}],stop_reason:'end_turn'}));});
afterEach(()=>{mounted.splice(0).forEach(handle=>handle.destroy());document.body.replaceChildren();localStorage.clear();});
function mount(options: Parameters<typeof mountAgentAssistant>[0]) {const handle=mountAgentAssistant(options);mounted.push(handle);document.body.append(handle.element);handle.open();return handle;}
function ask(handle:AgentAssistantHandle,text='Question'){const field=handle.element.querySelector<HTMLTextAreaElement>('textarea')!;field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}));handle.element.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}
it('uses the host page canvas during mount and after the document arrives', () => {
  const editorSlot = document.createElement('div');
  const getPageText = vi.fn(() => editorSlot.querySelector('article')?.textContent ?? '');
  const handle = mount({editorSlot, getPageText, openSettings: vi.fn()});
  expect(handle.editorSlot).toBe(editorSlot);
  expect(handle.element.contains(editorSlot)).toBe(true);
  expect(getPageText).toHaveReturnedWith('');
  const article = document.createElement('article');
  article.textContent = 'Compte rendu';
  editorSlot.append(article);
  handle.refreshPageActions();
  expect(getPageText).toHaveLastReturnedWith('Compte rendu');
});

describe('host assistant provider adapters',()=>{
  it('opens the file picker from + and lets a page skill supplement a draft', async () => {
    const response: AgentModel = vi.fn(async () => ({content:[{type:'text',text:'Résumé prêt'}],stop_reason:'end_turn'}));
    const handle = mount({getPageText:() => 'Texte de la réunion', openSettings:vi.fn(), acceptAttachments:true,
      skills:[{id:'summarize',label:'Résumer',prompt:'Summarize this document.'}], modelFor:() => response});
    await handle.refreshProviders();
    const plus = handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-attach]')!;
    const field = handle.element.querySelector('textarea')!;
    field.value = 'En trois lignes';
    field.dispatchEvent(new Event('input',{bubbles:true}));
    const picker = vi.spyOn(handle.element.querySelector<HTMLInputElement>('input[type=file]')!, 'click');
    plus.click();
    expect(picker).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('[data-blok-item-name=files]')!.click();
    expect(picker).toHaveBeenCalledOnce();
    plus.click();
    document.querySelector<HTMLElement>('[data-blok-item-name=skills]')!.click();
    await vi.waitFor(() => expect(document.querySelector('[placeholder="Rechercher une skill…"]')).not.toBeNull());
    const pickSkill = () => document.querySelector<HTMLElement>('[data-blok-item-name=summarize]');
    await vi.waitFor(() => expect(pickSkill()).not.toBeNull());
    pickSkill()!.click();
    expect(field.value).toBe('En trois lignes');
    expect(handle.element.querySelector('[data-blok-chat-tool-chips]')?.textContent).toContain('Résumer');
    handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-submit]')!.click();
    await vi.waitFor(() => expect(response).toHaveBeenCalledOnce());
    expect(vi.mocked(response).mock.calls[0][0].messages.at(-1)?.content).toContain('Summarize this document.\n\nEn trois lignes\n\nPage:\nTexte de la réunion');
    expect(handle.element.querySelector('[data-blok-chat-tool-chips]')).toBeNull();
  });
  it('enables web search for one message without sending the open page or searching the workspace', async () => {
    const find = vi.fn();
    const model: AgentModel = vi.fn(async () => ({content:[{type:'text',text:'Réponse web'}],stop_reason:'end_turn'}));
    const modelFor = vi.fn(() => model);
    const handle = mount({getPageText:() => 'Page interne', openSettings:vi.fn(), acceptAttachments:true,
      supportsWebSearch:id => id === 'codex', preferredProvider:() => 'codex', modelFor,
      workspaceSearch:{find,open:vi.fn()}});
    await handle.refreshProviders();
    handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-attach]')!.click();
    document.querySelector<HTMLElement>('[data-blok-item-name=web]')!.click();
    ask(handle,'Actualités du jour ?');
    await vi.waitFor(() => expect(handle.element.textContent).toContain('Réponse web'));
    expect(modelFor).toHaveBeenCalledWith('codex', expect.any(Function), true);
    expect(vi.mocked(model).mock.calls[0][0].messages).toEqual([{role:'user',content:'Actualités du jour ?'}]);
    expect(find).not.toHaveBeenCalled();
    ask(handle,'Bonjour');
    await vi.waitFor(() => expect(modelFor).toHaveBeenCalledTimes(2));
    expect(modelFor).toHaveBeenLastCalledWith('codex', expect.any(Function));
  });
  it('toggles the approval menu with successive presses on its trigger', async () => {
    const approval = {read:() => 'review' as const, write:vi.fn()};
    const handle = mount({getPageText:() => '', openSettings:vi.fn(), approval});
    await handle.refreshProviders();
    const trigger = handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-approvals]')!;
    for (const expanded of ['true', 'false', 'true']) {
      trigger.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, button:0}));
      trigger.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, button:0}));
      trigger.click();
      expect(trigger.getAttribute('aria-expanded')).toBe(expanded);
    }
    expect(approval.write).not.toHaveBeenCalled();
  });
  it('shows the two supported approval choices beside attachments and keeps the provider in settings', async () => {
    let mode: 'always' | 'review' = 'review';
    const approval = {read:() => mode, write:(value: typeof mode) => { mode = value; }};
    const handle = mount({getPageText:() => '', openSettings:vi.fn(), approval, providerSettingsKey:'key', acceptAttachments:true});
    await handle.refreshProviders();
    const trigger = handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-approvals]')!;
    expect(trigger.textContent).toBe('Examiner pour moi');
    trigger.click();
    document.querySelector<HTMLElement>('[data-blok-item-name=always]')!.click();
    await vi.waitFor(() => expect(trigger.textContent).toBe('Toujours demander'));
    expect(handle.element.querySelector('[data-blok-chat-provider-trigger]')).toBeNull();
  });
  it('routes each new turn through the workspace setting, including changes in another window', async () => {
    let preferred = 'codex';
    const listProviders = vi.fn(async () => [{id:'codex', label:'Codex'}, {id:'claude', label:'Claude'}]);
    const model: AgentModel = async () => ({content:[{type:'text', text:'Réponse'}], stop_reason:'end_turn'});
    const modelFor = vi.fn(() => model);
    const handle = mount({getPageText:() => '', openSettings:vi.fn(), providerSettingsKey:'workspace-key',
      listProviders, preferredProvider:() => preferred, modelFor});
    await handle.refreshProviders();
    expect(handle.element.querySelector('[data-blok-chat-provider-trigger]')).toBeNull();
    ask(handle);
    await vi.waitFor(() => expect(handle.element.textContent).toContain('Réponse'));
    expect(modelFor).toHaveBeenLastCalledWith('codex', expect.any(Function));

    preferred = 'claude';
    window.dispatchEvent(new StorageEvent('storage', {key:'workspace-key'}));
    await Promise.resolve();
    ask(handle, 'Suite');
    await vi.waitFor(() => expect(modelFor).toHaveBeenLastCalledWith('claude', expect.any(Function)));

    preferred = 'unavailable';
    window.dispatchEvent(new Event('blok:ai-settings-changed'));
    await vi.waitFor(() => expect(handle.element.textContent).toContain('fournisseur choisi est indisponible'));
    ask(handle);
    expect(modelFor).toHaveBeenCalledTimes(2);
  });
  it('opens the editor separately from chat and immediately hides the action on permission loss', async()=>{
    const editPage={available:vi.fn(()=>true),open:vi.fn()};
    const handle=mount({getPageText:()=>'',openSettings:vi.fn(),editPage,listProviders:async()=>[{id:'openai:test',label:'OpenAI'}]});
    await handle.refreshProviders();
    const edit=handle.element.querySelector<HTMLButtonElement>('[data-blok-agent-edit-page]')!;
    expect(edit.hidden).toBe(false);
    edit.click();
    expect(editPage.open).toHaveBeenCalledOnce();
    expect(handle.element.querySelector<HTMLElement>('[data-blok-agent-panel]')!.hidden).toBe(true);
    editPage.available.mockReturnValue(false);
    handle.refreshPageActions();
    expect(edit.hidden).toBe(true);
    edit.click();
    expect(editPage.open).toHaveBeenCalledOnce();
  });
  it('keeps opaque model IDs through composer selection and renders the captured provider label',async()=>{
    const response: AgentModel=vi.fn(async()=>({content:[{type:'text',text:'OpenAI answer'}],stop_reason:'end_turn'}));
    const modelFor=vi.fn(()=>response), selected=vi.fn();
    const handle=mount({getPageText:()=>'',openSettings:()=>undefined,listProviders:async()=>[{id:'openai:gpt-model',label:'GPT model'},{id:'openai:another',label:'Another model'}],preferredProvider:()=> 'openai:gpt-model',modelFor,onProviderSelected:selected});
    await handle.refreshProviders();expect(cli.inspect).not.toHaveBeenCalled();
    const choice=handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-provider-trigger]')!;expect(choice.value).toBe('openai:gpt-model');
    choice.click();document.querySelector<HTMLElement>('[data-blok-item-name="openai:another"]')!.click();expect(selected).toHaveBeenCalledWith('openai:another');
    await handle.refreshProviders();expect(choice.value).toBe('openai:another');
    ask(handle);
    await vi.waitFor(()=>expect(handle.element.textContent).toContain('OpenAI answer'));
    expect(modelFor).toHaveBeenCalledWith('openai:another',expect.any(Function));
    expect(handle.element.querySelector('[data-blok-agent-turn]')?.textContent).toContain('Another model');
    expect(cli.model).not.toHaveBeenCalled();
  });
  it('refreshes host providers through the public handle and settings event, removing revoked models',async()=>{
    let providers=[{id:'openai:first',label:'First'}];
    const handle=mount({getPageText:()=>'',openSettings:()=>undefined,listProviders:async()=>providers});await handle.refreshProviders();
    providers=[{id:'openai:second',label:'Second'}];window.dispatchEvent(new Event('blok:ai-settings-changed'));
    await vi.waitFor(()=>expect(handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-provider-trigger]')!.value).toBe('openai:second'));
    providers=[];await handle.refreshProviders();expect(handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-provider-trigger]')!.disabled).toBe(true);
  });
  it('retains default connected CLI discovery and the existing CLI model adapter',async()=>{
    const handle=mount({getPageText:()=>'',openSettings:()=>undefined,preferredProvider:()=> 'claude'});await handle.refreshProviders();
    expect(handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-provider-trigger]')!.value).toBe('claude');ask(handle);
    await vi.waitFor(()=>expect(handle.element.textContent).toContain('CLI answer'));expect(cli.model).toHaveBeenCalledWith({command:'claude'});
  });
  it('never passes an opaque host ID to the default CLI executor',async()=>{
    const handle=mount({getPageText:()=>'',openSettings:()=>undefined,listProviders:async()=>[{id:'openai:private',label:'OpenAI'}]});await handle.refreshProviders();ask(handle);
    await vi.waitFor(()=>expect(handle.element.textContent).toContain('nécessite un adaptateur'));
    expect(cli.model).not.toHaveBeenCalled();
  });
  it('uses a searchable real core menu for model catalogs and keeps Escape local to the menu',async()=>{
    const providers=Array.from({length:12},(_,i)=>({id:`openai:model-${i}`,label:`Model ${i}`}));
    const handle=mount({getPageText:()=>'',openSettings:()=>undefined,listProviders:async()=>providers});await handle.refreshProviders();
    handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-provider-trigger]')!.click();
    expect(document.querySelector('[data-blok-chat-model-menu] input')).not.toBeNull();expect(handle.element.querySelector('select')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    expect(handle.element.querySelector<HTMLElement>('[data-blok-agent-panel]')!.hidden).toBe(false);
    expect(handle.element.querySelector('[data-blok-chat-provider-trigger]')?.getAttribute('aria-expanded')).toBe('false');
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));expect(handle.element.querySelector<HTMLElement>('[data-blok-agent-panel]')!.hidden).toBe(true);
  });
  it('handles discovery errors without exposing stale selectable models',async()=>{
    const handle=mount({getPageText:()=>'',openSettings:()=>undefined,listProviders:async()=>{throw new Error('Session expirée');}});await handle.refreshProviders();
    expect(handle.element.querySelector<HTMLButtonElement>('[data-blok-chat-provider-trigger]')!.disabled).toBe(true);expect(handle.element.textContent).toContain('Session expirée');
  });
});

it('sends only fresh search results, links the source page and omits sourced turns from later requests', async () => {
  const find = vi.fn().mockResolvedValue([{id:'p1', title:'Budget', excerpt:'Trente euros'}]);
  const open = vi.fn();
  const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Trente [1]'}],stop_reason:'end_turn'});
  const handle = mount({ getPageText:()=>'Page active', openSettings:()=>{}, workspaceSearch:{find,open},
    listProviders:async()=>[{id:'model',label:'Modèle'}], modelFor:()=>model });
  expect(handle.element.querySelector('[data-blok-workspace-search], [data-blok-chat-page-context]')).toBeNull();
  await handle.refreshProviders();
  ask(handle, 'Quel budget ?');
  await vi.waitFor(() => expect(handle.element.querySelector('[data-blok-answer-sources] button')).toBeTruthy());
  expect(find).toHaveBeenCalledWith('Quel budget ?', expect.any(AbortSignal));
  expect(JSON.stringify(model.mock.calls[0]![0].messages)).toContain('Trente euros');
  handle.element.querySelector<HTMLButtonElement>('[data-blok-answer-sources] button')!.click();
  expect(open).toHaveBeenCalledWith('p1');
  ask(handle, 'Résume cette page');
  await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(2));
  expect(find).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(model.mock.calls[1]![0].messages)).toContain('Page active');
  expect(JSON.stringify(model.mock.calls[1]![0].messages)).not.toContain('Trente');
});

it('answers an empty workspace search locally and keeps failures distinct from no matches', async () => {
  const find = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Recherche indisponible'));
  const model = vi.fn<AgentModel>();
  const handle = mount({getPageText: () => '', openSettings: vi.fn(),
    workspaceSearch: {find, open: vi.fn()}, modelFor: () => model});
  await handle.refreshProviders();
  ask(handle, 'Combien de lunes a Saturne ?');
  await vi.waitFor(() => expect(handle.element.textContent).toContain('Je n’ai trouvé aucun passage pertinent'));
  expect(handle.element.querySelector('[data-blok-answer-sources]')).toBeNull();
  expect(model).not.toHaveBeenCalled();
  ask(handle, 'Et Jupiter ?');
  await vi.waitFor(() => expect(handle.element.querySelector('[role=alert]')?.textContent).toContain('Recherche indisponible'));
  expect(model).not.toHaveBeenCalled();
});

it('can still answer from the included current page when the space returns no hits', async () => {
  const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Le départ est vendredi.'}],stop_reason:'end_turn'});
  const handle = mount({getPageText: () => 'Le départ est vendredi.', openSettings: vi.fn(),
    workspaceSearch: {find: async () => [], open: vi.fn()}, modelFor: () => model});
  await handle.refreshProviders();
  ask(handle, 'Quel jour ?');
  await vi.waitFor(() => expect(handle.element.textContent).toContain('Le départ est vendredi.'));
  expect(JSON.stringify(model.mock.calls[0][0].messages)).toContain('vendredi');
  expect(handle.element.querySelector('[data-blok-answer-sources]')).toBeNull();
});

it.each(['INSUFFICIENT_EVIDENCE', 'Le montant est de 300 €.', 'Le montant est de 300 € [9].'])(
  'abstains when the model cannot support its answer from the workspace (%s)', async answer => {
    const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:answer}],stop_reason:'end_turn'});
    const handle = mount({getPageText: () => '', openSettings: vi.fn(),
      workspaceSearch: {find: async () => [{id:'rh',title:'Départ',excerpt:'Un entretien est prévu.'}], open: vi.fn()},
      modelFor: () => model});
    await handle.refreshProviders();
    ask(handle, 'Quel est le montant des indemnités ?');
    await vi.waitFor(() => expect(handle.element.textContent).toContain('Les passages consultés ne donnent pas assez'));
    expect(handle.element.querySelector('[data-blok-answer-sources]')).toBeNull();
  },
);

it('opens a cited source at the block the match came from', async () => {
  const find = vi.fn().mockResolvedValue([
    { id:'p0', title:'Passage voisin', excerpt:'Une autre espèce' },
    { id:'p1', title:'Compte rendu', excerpt:'La marmotte dort', blockId:'b-cible' },
    { id:'p2', title:'Page sans bloc', excerpt:'Trouvée par son titre' },
  ]);
  const open = vi.fn();
  const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Oui [2, 3]'}],stop_reason:'end_turn'});
  const handle = mount({ getPageText:()=>'', openSettings:()=>{}, workspaceSearch:{find,open},
    listProviders:async()=>[{id:'model',label:'Modèle'}], modelFor:()=>model });
  await handle.refreshProviders();
  ask(handle, 'Où dort la marmotte ?');
  await vi.waitFor(() => expect(handle.element.querySelectorAll('[data-blok-answer-sources] button')).toHaveLength(2));
  const links = handle.element.querySelectorAll<HTMLButtonElement>('[data-blok-answer-sources] button');

  expect(links[0]!.textContent).toBe('[2] Compte rendu');
  links[0]!.click();
  expect(open).toHaveBeenCalledWith('p1', 'b-cible');
  // Nothing to cite: the page opens as before, with no second argument to ignore.
  links[1]!.click();
  expect(open).toHaveBeenLastCalledWith('p2');
});

it('finds conversations in this session and reopens the selected one', async () => {
  const handle = mount({ getPageText: () => 'Contexte du document', openSettings: () => undefined });
  await handle.refreshProviders();
  expect(handle.searchableChats()).toEqual([]);
  ask(handle, 'Préparer les entretiens');
  await vi.waitFor(() => expect(handle.searchableChats()[0]?.excerpt).toContain('CLI answer'));
  const [original] = handle.searchableChats();
  expect(original.title).toBe('Préparer les entretiens');
  expect(original.excerpt).not.toContain('Contexte du document');
  handle.element.querySelector<HTMLButtonElement>('[data-blok-agent-new]')!.click();
  handle.close();
  handle.openChat(original.id);
  expect(handle.element.querySelector<HTMLElement>('[data-blok-agent-panel]')!.hidden).toBe(false);
  expect(handle.element.querySelector('[data-blok-agent-history]')?.getAttribute('aria-label')).toContain(original.title);
});

it('reopens a matching draft without sending it or replacing another draft', async () => {
  const handle = mount({getPageText:()=>'',openSettings:()=>{},listProviders:async()=>[]});
  const opener = handle.element.querySelector<HTMLButtonElement>('[data-blok-agent-toggle]')!;
  const field = handle.element.querySelector<HTMLTextAreaElement>('textarea')!;
  handle.close(); opener.focus(); opener.click();
  field.value = 'Préparer la réunion'; field.dispatchEvent(new Event('input',{bubbles:true}));
  handle.element.querySelector<HTMLButtonElement>('[data-blok-agent-new]')!.click();
  expect(field.value).toBe('');
  field.value = 'Deuxième brouillon'; field.dispatchEvent(new Event('input',{bubbles:true}));
  const history = handle.element.querySelector<HTMLButtonElement>('[data-blok-agent-history]')!;
  history.click();
  const search = handle.element.querySelector<HTMLInputElement>('[data-blok-agent-menu=history] input')!;
  expect(document.activeElement).toBe(search);
  search.value = 'reunion'; search.dispatchEvent(new Event('input',{bubbles:true}));
  expect(handle.element.querySelectorAll('[data-agent-chat-id]')).toHaveLength(1);
  search.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  expect(field.value).toBe('Préparer la réunion');
  expect(document.activeElement).toBe(field);
  history.click();
  search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(document.activeElement).toBe(history);
  history.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(document.activeElement).toBe(opener);
  expect(cli.model).not.toHaveBeenCalled();
});

it('switches all three views without remounting the composer or interrupting the active request', async () => {
  let finish!: (value: Awaited<ReturnType<AgentModel>>) => void;
  const model = vi.fn<AgentModel>(() => new Promise(resolve => { finish = resolve; }));
  const handle = mount({getPageText: () => '', openSettings: vi.fn(), modelFor: () => model});
  await handle.refreshProviders();
  const panel = handle.element.querySelector<HTMLElement>('[data-blok-agent-panel]')!;
  const field = panel.querySelector('textarea')!;
  const change = async (view: string) => {
    const options = panel.querySelector<HTMLButtonElement>('[data-blok-chat-options]')!;
    options.click();
    await vi.waitFor(() => expect(panel.querySelector('[data-blok-agent-mode-option]')).toBeTruthy());
    const button = panel.querySelector<HTMLButtonElement>(`[data-blok-agent-mode-option="${view}"]`)!;
    expect(button.closest('[hidden]')).toBeNull();
    button.click();
    await vi.waitFor(() => expect(options.getAttribute('aria-expanded')).toBe('false'));
    expect(panel.dataset.blokAgentMode).toBe(view);
    expect(panel.querySelector('textarea')).toBe(field);
  };
  field.value = 'Un brouillon à conserver';
  field.dispatchEvent(new Event('input', {bubbles:true}));
  await change('floating');
  await change('full');
  expect(field.value).toBe('Un brouillon à conserver');
  ask(handle, field.value);
  await vi.waitFor(() => expect(model).toHaveBeenCalledOnce());
  await change('side');
  expect(model.mock.calls[0][0].signal.aborted).toBe(false);
  finish({content:[{type:'text',text:'Réponse dans la même conversation'}],stop_reason:'end_turn'});
  await vi.waitFor(() => expect(panel.textContent).toContain('Réponse dans la même conversation'));
  expect(panel.querySelectorAll('[data-blok-agent-turn]')).toHaveLength(1);
  await change('full');
  handle.close();
  handle.open();
  expect(panel.getAttribute('role')).toBe('region');
  expect(panel.querySelectorAll('header > button')).toHaveLength(4);
  expect(localStorage.getItem('blok.shell.agent.panel-mode')).toBe('full');
});

it('copies a restorable conversation without storing raw RAG context', async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  const links = {copy, save:vi.fn(), read:vi.fn()};
  const options = {getPageText:()=>'Hidden page text', openSettings:vi.fn(), chatLinks:links};
  const first = mount(options);
  await first.refreshProviders();
  ask(first,'Résume cette page');
  await vi.waitFor(() => expect(first.element.textContent).toContain('CLI answer'));
  first.element.querySelector<HTMLButtonElement>('[data-blok-chat-options]')!.click();
  await vi.waitFor(() => expect(first.element.querySelector('[role=menu]')).toBeTruthy());
  const item = [...first.element.querySelectorAll<HTMLElement>('[role=menuitem]')].find(el=>el.textContent === 'Copier le lien')!;
  item.click();
  await vi.waitFor(() => expect(copy).toHaveBeenCalledOnce());
  const [record] = copy.mock.calls[0];
  expect(JSON.stringify(record)).not.toContain('Hidden page text');
  expect(record.turns[0].answer).toBe('CLI answer');
  links.read.mockReturnValue(record);
  const second = mount(options);
  second.openChat(record.id);
  expect(second.element.textContent).toContain('CLI answer');
});

it('keeps dropped images in the draft until send and answers even without a workspace match', async () => {
  const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Une image.'}],stop_reason:'end_turn'});
  const find = vi.fn(async () => []);
  const handle = mount({acceptAttachments:true, getPageText:() => '', openSettings:vi.fn(), modelFor:() => model,
    workspaceSearch:{find,open:vi.fn()}});
  await handle.refreshProviders();
  const form = handle.element.querySelector('form')!;
  const drop = () => {
    const event = new Event('drop', {bubbles:true,cancelable:true});
    Object.assign(event, {dataTransfer:{types:['Files'],files:[new File(['abc'], 'capture.png', {type:'image/png'})]}});
    form.dispatchEvent(event);
  };
  drop();
  const remove = () => form.querySelector<HTMLButtonElement>('[aria-label="Retirer capture.png"]');
  await vi.waitFor(() => expect(remove()).toBeTruthy());
  remove()!.click();
  expect(form.querySelector('img')).toBeNull();
  drop();
  await vi.waitFor(() => expect(remove()).toBeTruthy());
  expect(model).not.toHaveBeenCalled();
  ask(handle, 'Que vois-tu ?');
  await vi.waitFor(() => expect(model).toHaveBeenCalledOnce());
  expect(model.mock.calls[0][0].images).toEqual(['data:image/png;base64,YWJj']);
  expect(find).not.toHaveBeenCalled();
  expect(form.querySelector('img')).toBeNull();
});

it('reads the text of dropped Markdown and preserves the draft when a binary file is rejected', async () => {
  const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Lu.'}],stop_reason:'end_turn'});
  const handle = mount({acceptAttachments:true, getPageText:() => '', openSettings:vi.fn(), modelFor:() => model});
  await handle.refreshProviders();
  const form = handle.element.querySelector('form')!;
  const drop = (file: File) => {
    const event = new Event('drop', {bubbles:true, cancelable:true});
    Object.assign(event, {dataTransfer:{types:['Files'],files:[file]}});
    form.dispatchEvent(event);
  };
  drop(new File(['# Dossier\nÉchéance vendredi.'], 'projet.md'));
  await vi.waitFor(() => expect(form.querySelector('[aria-label="Retirer projet.md"]')).toBeTruthy());
  drop(new File(['\u0000binary'], 'programme.exe'));
  await vi.waitFor(() => expect(form.querySelector('[role="alert"]')).toBeTruthy());
  expect(model).not.toHaveBeenCalled();
  ask(handle, 'Quelle est l’échéance ?');
  await vi.waitFor(() => expect(model).toHaveBeenCalledOnce());
  expect(model.mock.calls[0][0].messages.at(-1)?.content).toContain('Échéance vendredi.');
  expect(model.mock.calls[0][0].images).toEqual([]);
});

it('keeps retrieved passages visible in activity independently of the final citations', async () => {
  const open = vi.fn();
  const model = vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Vendredi [1].'}],stop_reason:'end_turn'});
  const handle = mount({getPageText:()=>'Planning', getPageTitle:()=>'Calendrier', openSettings:vi.fn(),
    workspaceSearch:{find:async()=>[
      {id:'a',blockId:'1',title:'Départ',excerpt:'Vendredi'},
      {id:'b',blockId:'2',title:'Budget',excerpt:'Confidentiel'},
    ],open},modelFor:()=>model});
  await handle.refreshProviders();
  ask(handle,'Quel jour partons-nous ?');
  await vi.waitFor(()=>expect(handle.element.textContent).toContain('Vendredi [1].'));
  const activity = handle.element.querySelector<HTMLDetailsElement>('details[data-blok-chat-activity]')!;
  expect(activity).toBeTruthy();
  expect(activity.open).toBe(false);
  activity.querySelector('summary')!.click();
  expect(activity.open).toBe(true);
  expect(activity.textContent).toContain('Calendrier');
  // The record keeps both, and says which one the answer stood on.
  expect(activity.textContent).toContain('2 passages consultés, 1 cité');
  expect(activity.textContent).not.toContain('Confidentiel');
  const budget = [...activity.querySelectorAll('button')].find(b=>b.textContent === 'Budget')!;
  budget.click();
  expect(open).toHaveBeenCalledWith('b','2');
  expect(handle.element.querySelector('[data-blok-answer-sources]')?.textContent).not.toContain('Budget');
});

it('shows reported progress live and preserves its disclosure without adding a search for a greeting', async () => {
  let finish!: () => void;
  let report!: (status:string) => void;
  const pending = new Promise<void>(resolve => {finish = resolve;});
  const find = vi.fn(async () => []);
  const handle = mount({getPageText:()=>'Texte privé', openSettings:vi.fn(), workspaceSearch:{find,open:vi.fn()},
    modelFor:(_id, progress) => {report = progress; return async () => {
      progress('Réflexion en cours…');
      await pending;
      return {content:[{type:'text',text:'Bonjour !'}],stop_reason:'end_turn'};
    };}});
  await handle.refreshProviders();
  ask(handle, 'hello');
  const details = handle.element.querySelector<HTMLDetailsElement>('[data-blok-chat-activity]')!;
  await vi.waitFor(()=>expect(details.querySelector('summary .shimmer')?.textContent).toBe('Réflexion en cours…'));
  details.querySelector('summary')!.click();
  report('Recherche sur le Web…');
  expect(details.open).toBe(true);
  expect(details.querySelector('summary')?.textContent).toContain('Recherche sur le Web');
  finish();
  await vi.waitFor(()=>expect(details.querySelector('summary')?.textContent).toBe('Activité'));
  expect(details.open).toBe(true);
  expect(details.querySelector('ol')?.textContent).toContain('Recherche sur le Web');
  expect(details.textContent).not.toContain('Page ouverte');
  expect(find).not.toHaveBeenCalled();
});

it('plans a read-only count and uses the exact total returned by the database instead of passages',async()=>{
  const query=vi.fn(async()=>({title:'Matériel',total:81,rows:[]}));
  const find=vi.fn(async()=>[]);
  const model=vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:JSON.stringify({index:0,mode:'count',filters:[{column:'s',value:'En attente'}]})}],stop_reason:'end_turn'});
  const handle=mount({getPageText:()=>'',openSettings:vi.fn(),workspaceSearch:{find,open:vi.fn()},modelFor:()=>model,databases:{
    currentPage:()=>'',open:vi.fn(),query,list:async()=>[{page:'p',pageTitle:'RH',id:'db',title:'Matériel',columns:[{id:'s',name:'État',type:'status',options:[{id:'wait',label:'En attente'}]}]}],
  }});
  await handle.refreshProviders();
  ask(handle,'Combien de pièces en attente ?');
  await vi.waitFor(()=>expect(handle.element.textContent).toContain('Matériel — 81 lignes.'));
  expect(query).toHaveBeenCalledWith({page:'p',database:'db',filters:[{column:'s',value:'En attente'}]},expect.any(AbortSignal));
  expect(find).not.toHaveBeenCalled();
});

it('links a correction to the preceding answer and carries the clarification over to the next search',async()=>{
  const recordFeedback=vi.fn(),find=vi.fn(async()=>[{id:'p',title:'RH',excerpt:'Badge'}]);
  const model=vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Vendredi [1].'}],stop_reason:'end_turn'});
  const handle=mount({getPageText:()=>'',openSettings:vi.fn(),recordFeedback,workspaceSearch:{find,open:vi.fn()},modelFor:()=>model});
  await handle.refreshProviders();
  ask(handle,'Quels documents rendre ?');
  await vi.waitFor(()=>expect(handle.element.textContent).toContain('Vendredi [1].'));
  handle.element.querySelector<HTMLButtonElement>('[aria-label="Réponse à corriger"]')!.click();
  const id=recordFeedback.mock.calls[0][0];
  ask(handle,"Non, t’as pas compris");
  await vi.waitFor(()=>expect(handle.element.textContent).toContain('Quel point veux-tu que je reprenne'));
  expect(recordFeedback).toHaveBeenLastCalledWith(id,{vote:'down',correction:true});
  expect(model).toHaveBeenCalledTimes(1);
  ask(handle,'Le badge uniquement');
  await vi.waitFor(()=>expect(model).toHaveBeenCalledTimes(2));
  expect(find.mock.calls.at(-1)).toEqual(['Quels documents rendre ? — Le badge uniquement',expect.any(AbortSignal)]);
  expect(JSON.stringify(model.mock.calls[1][0].messages)).toContain('previousAnswerToCorrect');
});

it('reuses a confirmed correction across chats, reads the live count and forgets it on rejection',async()=>{
  const saved=new Map();
  const original='Combien de pièces ?';
  const memory={key:async(page:string,q:string)=>page+q,get:(key:string)=>saved.get(key),
    put:(key:string,value:unknown)=>value ? saved.set(key,value) : saved.delete(key)};
  const db={id:'db',page:'p',pageTitle:'Atelier',title:'Pièces',columns:[{id:'s',name:'État',type:'status',options:[{id:'wait',label:'En attente'}]}]};
  const plan=(filters:object[])=>({content:[{type:'text' as const,text:JSON.stringify({index:0,mode:'count',filters})}],stop_reason:'end_turn' as const});
  const model=vi.fn<AgentModel>().mockResolvedValueOnce(plan([])).mockResolvedValueOnce(plan([{column:'s',value:'En attente'}]));
  let total=10;
  const query=vi.fn(async()=>({title:'Pièces',total,rows:[]}));
  const open=()=>mount({getPageText:()=>'',openSettings:vi.fn(),modelFor:()=>model,
    databases:{currentPage:()=>'p',list:async()=>[db],query,open:vi.fn(),memory}});
  const chat=open(); await chat.refreshProviders(); ask(chat,original);
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('10 lignes'));
  total=3; ask(chat,'Non, je voulais dire seulement les pièces en attente');
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('3 lignes'));
  expect(saved.size).toBe(0);
  ask(chat,'Oui, c’est exactement ça');
  await vi.waitFor(()=>expect(saved.size).toBe(1));
  total=4;
  const next=open(); await next.refreshProviders(); ask(next,original);
  await vi.waitFor(()=>expect(next.element.textContent).toContain('4 lignes'));
  expect(model).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenLastCalledWith({page:'p',database:'db',filters:[{column:'s',value:'wait'}]},expect.any(AbortSignal));
  next.element.querySelector<HTMLButtonElement>('[aria-label="Réponse à corriger"]')!.click();
  expect(saved.size).toBe(0);
});

it('waits for the answer before naming a source, and exports a confirmed failing case',async()=>{
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  const model:AgentModel=()=>new Promise(resolve=>{finish=resolve;});
  const open=vi.fn(), recordFeedback=vi.fn(), writeText=vi.fn(async()=>{});
  const original=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
  try {
    const chat=mount({getPageText:()=>'',openSettings:vi.fn(),recordFeedback,modelFor:()=>model,
      workspaceSearch:{find:async()=>[{id:'depart',blockId:'procedure',title:'Départ',excerpt:'Rendre le badge.'}],open}});
    await chat.refreshProviders();
    ask(chat,'Quel montant après un départ ?');
    // A hit is a candidate (USER, 2026-11-29): naming it while the model is
    // still reading promises a reference the answer may never stand on.
    const source=()=>chat.element.querySelector<HTMLButtonElement>('[data-blok-answer-sources] button');
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    expect(source()).toBeNull();
    finish({content:[{type:'text',text:'500 euros [1].'}],stop_reason:'end_turn'});
    await vi.waitFor(()=>expect(chat.element.textContent).toContain('500 euros'));
    await vi.waitFor(()=>expect(source()).toBeTruthy());
    source()!.click();
    expect(open).toHaveBeenCalledWith('depart','procedure');
    chat.element.querySelector<HTMLButtonElement>('[aria-label="Réponse à corriger"]')!.click();
    const button=(label:string)=>[...chat.element.querySelectorAll('button')].find(b=>b.textContent===label)!;
    button('Réponse inventée').click();
    expect(recordFeedback.mock.calls.at(-1)?.[1]).toMatchObject({reason:'invented',vote:'down'});
    expect(button('Copier le cas').disabled).toBe(true);
    chat.element.querySelector<HTMLInputElement>('[data-blok-chat-case] input[type=checkbox]')!.click();
    await vi.waitFor(()=>expect(button('Copier le cas').disabled).toBe(false));
    button('Copier le cas').click();
    await vi.waitFor(()=>expect(writeText).toHaveBeenCalled());
    expect(JSON.parse(String(writeText.mock.calls[0]?.at(0)))).toEqual({
      question:'Quel montant après un départ ?',expectedBlockId:null,reason:'invented',citedBlockIds:['procedure']});
  } finally {
    if(original) Object.defineProperty(navigator,'clipboard',original);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('withholds a generated answer when an uncited input page becomes private during generation', async () => {
  const check = vi.fn(async () => ['public']);
  const model = vi.fn<AgentModel>().mockResolvedValue({
    content:[{type:'text', text:'Texte confidentiel [1]'}], stop_reason:'end_turn',
  });
  const handle = mount({getPageText:()=>'', openSettings:vi.fn(), modelFor:()=>model,
    workspaceSearch:{open:vi.fn(), readablePages:check, find:async()=>[
      {id:'public', title:'Calendrier', excerpt:'Réunion mercredi.'},
      {id:'revoked', title:'Titre retiré', excerpt:'Texte confidentiel'},
    ]}});
  await handle.refreshProviders();
  ask(handle, 'Quand a lieu la réunion ?');
  await vi.waitFor(()=>expect(handle.element.querySelector('[role="alert"]')?.textContent).toContain('plus accessible'));
  expect(check).toHaveBeenCalledWith(['public','revoked'], expect.any(AbortSignal));
  expect(handle.element.textContent).not.toContain('Texte confidentiel');
  expect(handle.element.textContent).not.toContain('Titre retiré');
  expect(handle.searchableChats()[0].excerpt).not.toContain('Texte confidentiel');
});

it('redacts a credential around an ordinary cited answer and preserves useful contact details', async () => {
  const token = 'ghp_' + 'a1B2'.repeat(9);
  const model = vi.fn<AgentModel>().mockResolvedValue({
    content:[{type:'text',text:'Écris à Léa <lea@example.test> avant vendredi [1]. Clé '+token}], stop_reason:'end_turn',
  });
  const handle = mount({getPageText:()=>'',openSettings:vi.fn(),modelFor:()=>model,
    workspaceSearch:{open:vi.fn(),readablePages:async ids=>ids,find:async()=>[
      {id:'rh',title:'Départ',excerpt:'Léa <lea@example.test>. Clé '+token},
    ]}});
  await handle.refreshProviders();
  ask(handle, 'Qui contacter ?');
  const expected = 'Écris à Léa <lea@example.test> avant vendredi [1]. Clé [clé masquée]';
  await vi.waitFor(()=>expect(handle.element.querySelector('[data-blok-chat-message="assistant"] [data-blok-chat-message-body]')?.textContent).toBe(expected));
  expect(JSON.stringify(model.mock.calls[0][0].messages)).not.toContain(token);
  expect(handle.searchableChats()[0].excerpt).toContain(expected);
});

it('omits an inaccessible past page on follow-up and keeps the current page answer', async () => {
  let current = 'first';
  const model = vi.fn<AgentModel>().mockResolvedValue({
    content:[{type:'text',text:'Réponse à la question.'}], stop_reason:'end_turn',
  });
  const check = vi.fn(async (ids: string[]) => ids.filter(id => id === current));
  const handle = mount({getPageText:()=>current === 'first' ? 'Ancienne consigne privée' : 'Nouvelle consigne publique',
    openSettings:vi.fn(),modelFor:()=>model,databases:{currentPage:()=>current,list:async()=>[],query:vi.fn(),open:vi.fn()},
    workspaceSearch:{open:vi.fn(),find:vi.fn(),readablePages:check}});
  await handle.refreshProviders();
  ask(handle, 'Résume cette page');
  await vi.waitFor(()=>expect(handle.element.querySelectorAll('[data-blok-chat-message="assistant"]')).toHaveLength(1));
  current = 'second';
  ask(handle, 'Quel est le titre de cette page ?');
  await vi.waitFor(()=>expect(handle.element.querySelectorAll('[data-blok-chat-message="assistant"]')).toHaveLength(2));
  expect(JSON.stringify(model.mock.calls[1][0].messages)).toContain('Nouvelle consigne publique');
  expect(JSON.stringify(model.mock.calls[1][0].messages)).not.toContain('Ancienne consigne privée');
  check.mockClear();
  ask(handle,'Bonjour');
  await vi.waitFor(()=>expect(handle.element.querySelectorAll('[data-blok-chat-message="assistant"]')).toHaveLength(3));
  expect(check).not.toHaveBeenCalled();
});

it('rechecks the private target behind the guide excerpt even when only the guide was cited', async () => {
  const check = vi.fn(async () => ['guide']);
  const model = vi.fn<AgentModel>().mockResolvedValue({
    content:[{type:'text', text:'Le guide renvoie au Budget 2027 [1].'}], stop_reason:'end_turn',
  });
  const handle = mount({getPageText:()=>'', openSettings:vi.fn(), modelFor:()=>model,
    workspaceSearch:{open:vi.fn(), readablePages:check, find:async()=>[
      {id:'guide', title:'Guide', excerpt:'Lien vers Budget 2027', contextPageIds:['budget']},
    ]}});
  await handle.refreshProviders();
  ask(handle,'Quel document le guide recommande-t-il ?');
  await vi.waitFor(()=>expect(handle.element.querySelector('[role="alert"]')?.textContent).toContain('plus accessible'));
  expect(check).toHaveBeenCalledWith(['guide','budget'], expect.any(AbortSignal));
  expect(handle.element.textContent).not.toContain('Budget 2027');
});

it('withholds stale link titles from the current page before sending them to the model', async () => {
  const model=vi.fn<AgentModel>();
  const handle=mount({getPageText:()=>'Lien vers Budget 2027',getPageLinkIds:()=>['budget'],openSettings:vi.fn(),modelFor:()=>model,
    workspaceSearch:{open:vi.fn(),find:vi.fn(),readablePages:async()=>[]}});
  await handle.refreshProviders();
  ask(handle,'Résume cette page');
  await vi.waitFor(()=>expect(handle.element.querySelector('[role="alert"]')?.textContent).toContain('Actualise'));
  expect(model).not.toHaveBeenCalled();
});

it('answers the copy button with a visible confirmation, then gives it back',async()=>{
  const writeText=vi.fn(async()=>{});
  const original=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
  vi.useFakeTimers({shouldAdvanceTime:true});
  try {
    const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
      modelFor:()=>async()=>({content:[{type:'text',text:'Deux images, deux légendes.'}],stop_reason:'end_turn'})});
    await chat.refreshProviders();
    ask(chat,'La page a-t-elle des images ?');
    const copy=()=>chat.element.querySelector<HTMLButtonElement>('[data-blok-chat-copy]')!;
    await vi.waitFor(()=>expect(copy()).toBeTruthy());
    // Icon only, like the thumbs beside it: the name is for the reader who cannot see it.
    expect(copy().textContent).toBe('');
    expect(copy().getAttribute('aria-label')).toBe('Copier la réponse');
    copy().click();
    await vi.waitFor(()=>expect(copy().getAttribute('aria-label')).toBe('Copié'));
    expect(writeText).toHaveBeenCalledWith('Deux images, deux légendes.');
    // A second press while the check is up copies nothing twice.
    copy().click();
    expect(writeText).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2500);
    await vi.waitFor(()=>expect(copy().getAttribute('aria-label')).toBe('Copier la réponse'));
  } finally {
    vi.useRealTimers();
    if(original) Object.defineProperty(navigator,'clipboard',original);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('says so when the copy fails, because a check would claim it worked',async()=>{
  const writeText=vi.fn(async()=>{throw new Error('refusé');});
  const original=Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
  try {
    const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
      modelFor:()=>async()=>({content:[{type:'text',text:'Réponse'}],stop_reason:'end_turn'})});
    await chat.refreshProviders();
    ask(chat,'Question');
    const copy=()=>chat.element.querySelector<HTMLButtonElement>('[data-blok-chat-copy]')!;
    await vi.waitFor(()=>expect(copy()).toBeTruthy());
    copy().click();
    await vi.waitFor(()=>expect(chat.element.querySelector('[data-blok-chat-copy-failed]')?.textContent).toBe('Copie impossible'));
    expect(copy().getAttribute('aria-label')).toBe('Copier la réponse');
  } finally {
    if(original) Object.defineProperty(navigator,'clipboard',original);
    else Reflect.deleteProperty(navigator,'clipboard');
  }
});

it('keeps a passing phase in the live line instead of filing each one in the record',async()=>{
  let report!:(status:string,kind?:'deed'|'beat')=>void;
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  const modelFor=vi.fn((_id:string,onProgress:(status:string,kind?:'deed'|'beat')=>void)=>{
    report=onProgress;
    return ()=>new Promise<Awaited<ReturnType<AgentModel>>>(resolve=>{finish=resolve;});
  });
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),modelFor});
  await chat.refreshProviders();
  ask(chat,'Question');
  await vi.waitFor(()=>expect(report).toBeTruthy());
  report('Connexion à Codex…','beat');
  report('Préparation de la requête…','beat');
  report('Recherche sur le Web…','deed');
  report('Réflexion en cours…','beat');
  const activity=()=>chat.element.querySelector('[data-blok-chat-activity]')!;
  const record=()=>[...activity().querySelectorAll('ol > li')].map(li=>li.firstChild?.textContent ?? '');
  await vi.waitFor(()=>expect(activity().querySelector('summary')?.textContent).toContain('Réflexion en cours…'));
  // The live line already says it; the record keeps deeds, not heartbeats.
  expect(record()).not.toContain('Connexion à Codex…');
  expect(record()).not.toContain('Préparation de la requête…');
  expect(record()).not.toContain('Réflexion en cours…');
  expect(record()).toContain('Recherche sur le Web…');
  finish({content:[{type:'text',text:'Réponse'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Réponse'));
  expect(record()).not.toContain('Réflexion en cours…');
});

it('shows a cited page as a page, not as a web link',async()=>{
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    modelFor:()=>async()=>({content:[{type:'text',text:'Réponse [1].'}],stop_reason:'end_turn'}),
    workspaceSearch:{find:async()=>[{id:'spec',title:'Images, icônes et styles',excerpt:'…'}],open:vi.fn()}});
  await chat.refreshProviders();
  ask(chat,'Question sur les images');
  const cited=()=>chat.element.querySelector<HTMLElement>('[data-blok-chat-activity] ol button');
  await vi.waitFor(()=>expect(cited()).toBeTruthy());
  expect(getComputedStyle(cited()!).textDecorationLine).not.toContain('underline');
});

it('names a passage only once the answer has used it',async()=>{
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    modelFor:()=>()=>new Promise(resolve=>{finish=resolve;}),
    workspaceSearch:{find:async()=>[
      {id:'images',title:'Images, icônes et styles',excerpt:'…'},
      {id:'widgets',title:'Les widgets de mise en page',excerpt:'…'},
      {id:'backup',title:'Que contient une sauvegarde restaurable ?',excerpt:'…'},
    ],open:vi.fn()}});
  await chat.refreshProviders();
  ask(chat,'Que contient une sauvegarde ?');
  const pills=()=>[...chat.element.querySelectorAll('[data-blok-answer-sources] button')].map(b=>b.textContent ?? '');
  // The record already says five were found; promising them as references
  // before the model has read one is a promise the answer may not keep.
  await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
  expect(pills()).toEqual([]);
  finish({content:[{type:'text',text:'Une sauvegarde contient les pages [3].'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Une sauvegarde contient'));
  // Only the one the answer stood on.
  expect(pills()).toEqual(['[3] Que contient une sauvegarde restaurable ?']);
});

it('gives each deed its duration and drops the ellipsis once it is over',async()=>{
  let report!:(status:string,kind?:'deed'|'beat')=>void;
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  let now=1000;
  vi.spyOn(Date,'now').mockImplementation(()=>now);
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    modelFor:(_id,onProgress)=>{report=onProgress;return ()=>new Promise(resolve=>{finish=resolve;});}});
  await chat.refreshProviders();
  ask(chat,'Question');
  await vi.waitFor(()=>expect(report).toBeTruthy());
  now=1400; report('Recherche sur le Web…','deed');
  now=2500; report('Appel d’un outil…','deed');
  now=4700; finish({content:[{type:'text',text:'Réponse'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Réponse'));
  const record=()=>[...chat.element.querySelectorAll('[data-blok-chat-activity] ol > li')]
    .map(li=>(li.firstChild?.textContent ?? '')+(li.querySelector('[data-blok-chat-step-ms]')?.textContent ?? ''));
  // A finished deed is not still running: the ellipsis goes, the duration comes.
  expect(record()).toContain('Recherche sur le Web1,1 s');
  expect(record()).toContain('Appel d’un outil2,2 s');
  expect(record().join(' ')).not.toContain('…');
});

it('leaves the activity folded, and leaves it open when the reader opened it',async()=>{
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),modelFor:()=>()=>new Promise(resolve=>{finish=resolve;})});
  await chat.refreshProviders();
  ask(chat,'Question');
  const details=()=>chat.element.querySelector<HTMLDetailsElement>('[data-blok-chat-activity]')!;
  await vi.waitFor(()=>expect(details()).toBeTruthy());
  expect(details().open).toBe(false);
  finish({content:[{type:'text',text:'Réponse'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Réponse'));
  expect(details().open).toBe(false);
});

it('shows the open page’s images to the model, and lets an attachment keep its place',async()=>{
  const model=vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Deux captures.'}],stop_reason:'end_turn'});
  const getPageImages=vi.fn(async()=>['data:image/png;base64,REPOS','data:image/png;base64,SURVOL']);
  const chat=mount({getPageText:()=>'Spec — le sommaire flottant',openSettings:vi.fn(),getPageImages,modelFor:()=>model});
  await chat.refreshProviders();
  ask(chat,'De quoi parlent les images de cette page ?');
  await vi.waitFor(()=>expect(model).toHaveBeenCalledOnce());
  expect(model.mock.calls[0][0].images).toEqual(['data:image/png;base64,REPOS','data:image/png;base64,SURVOL']);
});

it('does not read the page’s images when the page itself is not sent',async()=>{
  const model=vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Bonjour !'}],stop_reason:'end_turn'});
  const getPageImages=vi.fn(async()=>['data:image/png;base64,REPOS']);
  const chat=mount({getPageText:()=>'Spec — le sommaire flottant',openSettings:vi.fn(),getPageImages,
    supportsWebSearch:()=>true,preferredProvider:()=>'codex',modelFor:()=>model});
  await chat.refreshProviders();
  chat.element.querySelector<HTMLButtonElement>('[data-blok-chat-web]')?.click();
  ask(chat,'hello');
  await vi.waitFor(()=>expect(model).toHaveBeenCalledOnce());
  expect(getPageImages).not.toHaveBeenCalled();
  expect(model.mock.calls[0][0].images).toBeUndefined();
});

it('shows which of the page’s images it actually handed over',async()=>{
  const model=vi.fn<AgentModel>().mockResolvedValue({content:[{type:'text',text:'Deux captures.'}],stop_reason:'end_turn'});
  const chat=mount({getPageText:()=>'Spec',openSettings:vi.fn(),modelFor:()=>model,
    getPageImages:async()=>['data:image/png;base64,REPOS','data:image/png;base64,SURVOL']});
  await chat.refreshProviders();
  ask(chat,'De quoi parlent les images ?');
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Deux captures.'));
  const shown=[...chat.element.querySelectorAll<HTMLImageElement>('[data-blok-chat-step-images] img')].map(img=>img.src);
  // A claim the reader cannot check is not a disclosure.
  expect(shown).toEqual(['data:image/png;base64,REPOS','data:image/png;base64,SURVOL']);
  expect(chat.element.textContent).toContain('2 images de la page incluses');
});

it('paints the answer as it is written, then settles on the final text',async()=>{
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  let stream!:(event:{type:'text';text:string})=>void;
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    modelFor:()=>request=>{
      stream=event=>request.onStream?.(event);
      return new Promise(resolve=>{finish=resolve;});
    }});
  await chat.refreshProviders();
  ask(chat,'Question');
  await vi.waitFor(()=>expect(stream).toBeTypeOf('function'));
  const body=()=>chat.element.querySelector('[data-blok-chat-message="assistant"] [data-blok-chat-message-body]')?.textContent;
  // Each event carries everything written so far, so a redaction never sees
  // a secret cut in half by a chunk boundary.
  stream({type:'text',text:'Cette page décrit'});
  await vi.waitFor(()=>expect(body()).toBe('Cette page décrit'));
  stream({type:'text',text:'Cette page décrit le sommaire flottant.'});
  await vi.waitFor(()=>expect(body()).toBe('Cette page décrit le sommaire flottant.'));
  // Nothing is offered to copy or rate until the turn is actually over.
  expect(chat.element.querySelector('[data-blok-chat-copy]')).toBeNull();
  finish({content:[{type:'text',text:'Cette page décrit le sommaire flottant.'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.querySelector('[data-blok-chat-copy]')).toBeTruthy());
  expect(body()).toBe('Cette page décrit le sommaire flottant.');
});

it('keeps the conversation across a reload, without its drafts or its thumbnails',async()=>{
  const written:unknown[][]=[];
  const history={read:()=>[],write:(chats:unknown[])=>{written.push(chats);}};
  const first=mount({getPageText:()=>'Spec',openSettings:vi.fn(),chatHistory:history,
    getPageImages:async()=>['data:image/png;base64,LOURD'],
    modelFor:()=>async()=>({content:[{type:'text',text:'Le sommaire flottant.'}],stop_reason:'end_turn'})});
  await first.refreshProviders();
  ask(first,'De quoi parle cette page ?');
  await vi.waitFor(()=>expect(written.length).toBeGreaterThan(0));
  const saved=written.at(-1) as {turns:{question:string;answer:string}[]}[];
  expect(saved[0].turns).toEqual([{question:'De quoi parle cette page ?',answer:'Le sommaire flottant.',
    label:expect.any(String),sources:undefined,contextPages:[]}]);
  // The record's thumbnails are data URLs; carrying them would fill the store.
  expect(JSON.stringify(saved)).not.toContain('LOURD');
  first.destroy();
  // What a reload sees.
  const again=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    chatHistory:{read:()=>saved,write:()=>{}},modelFor:()=>async()=>({content:[],stop_reason:'end_turn'})});
  expect(again.element.textContent).toContain('De quoi parle cette page ?');
  expect(again.element.textContent).toContain('Le sommaire flottant.');
});

it('offers workspace openers full screen, where no page is being read',async()=>{
  // The page stays open behind the full-screen assistant, so reading the
  // canvas said "there is a page" and offered to summarise "this page" —
  // about a page the reader cannot see. Full screen stands on its own.
  localStorage.setItem('blok.shell.agent.panel-mode','full');
  const chat=mount({getPageText:()=>'Le texte de la page encore ouverte derrière',openSettings:vi.fn(),
    modelFor:()=>async()=>({content:[{type:'text',text:'Réponse'}],stop_reason:'end_turn'})});
  await chat.refreshProviders();
  const offered=()=>[...chat.element.querySelectorAll('[data-blok-chat-suggestion]')].map(node=>node.getAttribute('data-blok-chat-suggestion'));
  await vi.waitFor(()=>expect(offered().length).toBeGreaterThan(0));
  expect(offered()).toEqual(['search','recap','draft']);
  chat.destroy();

  // Beside the page, the offer is about the page again.
  localStorage.setItem('blok.shell.agent.panel-mode','side');
  const beside=mount({getPageText:()=>'Le texte de la page',openSettings:vi.fn(),
    modelFor:()=>async()=>({content:[{type:'text',text:'Réponse'}],stop_reason:'end_turn'})});
  await beside.refreshProviders();
  await vi.waitFor(()=>expect(beside.element.querySelector('[data-blok-chat-suggestion="summary"]')).toBeTruthy());
});

it('says how many passages the answer actually stood on, once it has',async()=>{
  // The record must keep every passage that was read — that is the audit — but
  // leaving the count at "found" lets five irrelevant titles stand as if they
  // had all served. What served is known only when the answer is in.
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    modelFor:()=>()=>new Promise(resolve=>{finish=resolve;}),
    workspaceSearch:{find:async()=>[
      {id:'a',title:'Page A',excerpt:'…'},{id:'b',title:'Page B',excerpt:'…'},{id:'c',title:'Page C',excerpt:'…'},
    ],open:vi.fn()}});
  await chat.refreshProviders();
  ask(chat,'Que dit la page B ?');
  const activity=()=>chat.element.querySelector('[data-blok-chat-activity]')!;
  await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
  await vi.waitFor(()=>expect(activity().textContent).toContain('3 passages trouvés'));
  finish({content:[{type:'text',text:'La page B dit ceci [2].'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('La page B dit ceci'));
  expect(activity().textContent).toContain('3 passages consultés, 1 cité');
  // The three stay listed: what was read is the trace, and it does not vanish.
  expect(activity().textContent).toContain('Page A');
  expect(activity().textContent).toContain('Page C');
});

it('does not search the workspace for an instruction addressed to the model',async()=>{
  // "réponds exactement : ok" asks nothing of the pages. Searching anyway cost
  // a round trip and filed five titles that shared a word and nothing else.
  const find=vi.fn(async()=>[{id:'a',title:'Sondage',excerpt:'…'}]);
  const chat=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    modelFor:()=>async()=>({content:[{type:'text',text:'ok'}],stop_reason:'end_turn'}),
    workspaceSearch:{find,open:vi.fn()}});
  await chat.refreshProviders();
  ask(chat,'réponds exactement : ok');
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('ok'));
  expect(find).not.toHaveBeenCalled();
});

it('still searches when the instruction names the workspace, or asks the pages something',async()=>{
  const find=vi.fn(async()=>[{id:'a',title:'Une page',excerpt:'…'}]);
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    modelFor:()=>async()=>({content:[{type:'text',text:'Réponse [1].'}],stop_reason:'end_turn'}),
    workspaceSearch:{find,open:vi.fn()}});
  await chat.refreshProviders();
  // A verb that looks like an instruction, but it points at the workspace.
  ask(chat,'réponds avec ce que dit l’espace sur les sauvegardes');
  await vi.waitFor(()=>expect(find).toHaveBeenCalledOnce());
  // And a plain question is never mistaken for an instruction.
  ask(chat,'Que contient une sauvegarde ?');
  await vi.waitFor(()=>expect(find).toHaveBeenCalledTimes(2));
});

it('never flashes the no-evidence sentinel while the answer is being written',async()=>{
  // The model is told to answer "INSUFFICIENT_EVIDENCE" when the passages do
  // not carry the answer, and that machine word is swapped for a sentence once
  // the turn settles. Painting the stream verbatim showed it letter by letter
  // first — the reader watched a shouted token turn into prose.
  let finish!:(answer:Awaited<ReturnType<AgentModel>>)=>void;
  let stream!:(event:{type:'text';text:string})=>void;
  const chat=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    workspaceSearch:{find:async()=>[{id:'p1',title:'Une page',excerpt:'Un passage',number:1}],open:vi.fn()},
    modelFor:()=>request=>{stream=event=>request.onStream?.(event);return new Promise(resolve=>{finish=resolve;});}});
  await chat.refreshProviders();
  ask(chat,'Que dit la spec ?');
  await vi.waitFor(()=>expect(stream).toBeTypeOf('function'));
  for (const text of ['INSUFF','INSUFFICIENT_EVID','INSUFFICIENT_EVIDENCE']) {
    stream({type:'text',text});
    expect(chat.element.textContent).not.toContain('INSUFF');
  }
  finish({content:[{type:'text',text:'INSUFFICIENT_EVIDENCE'}],stop_reason:'end_turn'});
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('ne donnent pas assez'));
  expect(chat.element.textContent).not.toContain('INSUFFICIENT_EVIDENCE');
});

it('replays a reloaded conversation with what was asked, not a hole',async()=>{
  // A stored turn keeps `question`, never the `sent` text built when it was
  // asked. Adopting one without filling `sent` back in replayed the history
  // with `content: undefined`, and every provider adapter maps over that text.
  const saved=[{id:crypto.randomUUID(),turns:[{question:'Où en est le sprint ?',answer:'À mi-course.',label:'Codex'}]}];
  const model: AgentModel = vi.fn(async()=>({content:[{type:'text',text:'Réponse.'}],stop_reason:'end_turn'}));
  const chat=mount({getPageText:()=>'',openSettings:vi.fn(),
    chatHistory:{read:()=>saved,write:()=>{}},modelFor:()=>model});
  await chat.refreshProviders();
  ask(chat,'Et maintenant ?');
  await vi.waitFor(()=>expect(model).toHaveBeenCalledOnce());
  const messages=vi.mocked(model).mock.calls[0][0].messages;
  expect(messages.map(message=>message.content)).not.toContain(undefined);
  expect(messages[0]).toEqual({role:'user',content:'Où en est le sprint ?'});
});

it('adopts a history the server hands over late, unless the reader already spoke',async()=>{
  const saved=[{id:crypto.randomUUID(),turns:[{question:'Où en est le sprint ?',answer:'À mi-course.',label:'Codex'}]}];
  let hand:(chats:typeof saved)=>void=()=>{};
  const late=new Promise<typeof saved>(resolve=>{hand=resolve;});
  const chat=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    chatHistory:{read:()=>late,write:()=>{}},
    modelFor:()=>async()=>({content:[{type:'text',text:'Réponse.'}],stop_reason:'end_turn'})});
  // Nothing is on screen yet: a server-held history has not arrived.
  expect(chat.element.textContent).not.toContain('Où en est le sprint ?');
  hand(saved);
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Où en est le sprint ?'));
  chat.destroy();

  // The same race, lost the other way: the reader asked before it landed.
  let handSecond:(chats:typeof saved)=>void=()=>{};
  const slower=new Promise<typeof saved>(resolve=>{handSecond=resolve;});
  const busy=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    chatHistory:{read:()=>slower,write:()=>{}},
    modelFor:()=>async()=>({content:[{type:'text',text:'Réponse.'}],stop_reason:'end_turn'})});
  await busy.refreshProviders();
  ask(busy,'Ma question à moi');
  await vi.waitFor(()=>expect(busy.element.textContent).toContain('Ma question à moi'));
  handSecond(saved);
  await slower;
  await Promise.resolve();
  expect(busy.element.textContent).toContain('Ma question à moi');
  expect(busy.element.textContent).not.toContain('Où en est le sprint ?');
});

it('opens a handed-over image large, and closes it on Escape',async()=>{
  const chat=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    getPageImages:async()=>['data:image/png;base64,REPOS'],
    modelFor:()=>async()=>({content:[{type:'text',text:'Une capture.'}],stop_reason:'end_turn'})});
  await chat.refreshProviders();
  ask(chat,'Montre');
  const thumb=()=>chat.element.querySelector<HTMLElement>('[data-blok-chat-step-images] button');
  await vi.waitFor(()=>expect(thumb()).toBeTruthy());
  // A 56×40 receipt is too small to read: it must open to be of any use.
  thumb()!.click();
  const viewer=()=>document.querySelector<HTMLElement>('[data-blok-chat-image-viewer]');
  await vi.waitFor(()=>expect(viewer()).toBeTruthy());
  expect(viewer()!.querySelector('img')?.src).toBe('data:image/png;base64,REPOS');
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await vi.waitFor(()=>expect(viewer()).toBeNull());
});

it('offers the rest of a paged history, and only while there is a page left',async()=>{
  const page=(id:string,question:string)=>({id,turns:[{question,answer:'Oui.',label:'Codex'}]});
  const asked:(string|undefined)[]=[];
  const chat=mount({getPageText:()=>'Spec',openSettings:vi.fn(),
    chatHistory:{read:(cursor?:string)=>{asked.push(cursor);
      return Promise.resolve(cursor
        ? {chats:[page('vieille','Une question d’avant')]}
        : {chats:[page('recente','Une question récente')],nextCursor:'curseur-1'});},write:()=>{}},
    modelFor:()=>async()=>({content:[],stop_reason:'end_turn'})});
  const history=()=>chat.element.querySelector<HTMLElement>('[data-blok-agent-history]');
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Une question récente'));
  history()!.click();
  const more=()=>chat.element.querySelector<HTMLElement>('[data-blok-chat-load-more]');
  await vi.waitFor(()=>expect(more()).toBeTruthy());
  more()!.click();
  await vi.waitFor(()=>expect(chat.element.textContent).toContain('Une question d’avant'));
  expect(asked).toEqual([undefined,'curseur-1']);
  // The last page says nothing follows it, so nothing offers to fetch one.
  await vi.waitFor(()=>expect(more()).toBeNull());
  chat.destroy();
});
