import React, { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ArrowUp, ChevronDown, Plus, Square, X } from 'lucide';
import { Icon } from './icon';
import { PopoverDesktop } from '../../components/utils/popover';
import { PopoverEvent } from '../../../types/utils/popover/popover-event';
import { IconCheck20, IconGlobe20, IconLibrary20, IconPaperclip20 } from '../../components/icons';

import { fileAccept, readAttachments, type ChatAttachment } from './attachments';
import { AttachmentPreview } from './attachment-preview';

export interface ChatProvider {
  id: string;
  label: string;
}

export interface ChatSkill { id: string; label: string; prompt: string }
export interface ChatDraftTools { skill?: string; web?: boolean }

export interface ChatComposerOptions {
  skills?: readonly ChatSkill[];
  getSkills?(provider: string): readonly ChatSkill[];
  supportsWebSearch?: (provider: string) => boolean;
  providers: readonly ChatProvider[];
  selectedProvider?: string;
  hideProviderPicker?: boolean;
  approval?: {read(): 'always' | 'review'; write(mode: 'always' | 'review'): void};
  sendLabel?: string;
  acceptAttachments?: boolean;
  onSend: (message: string, provider: string, attachments?: ChatAttachment[]) => void;
  onStop?: () => void;
  onProviderChange?: (provider: string) => void;
}

export interface ChatComposerHandle {
  element: HTMLFormElement;
  field: HTMLTextAreaElement;
  submit: HTMLButtonElement;
  setRunning: (running: boolean) => void;
  setProviders: (providers: readonly ChatProvider[], selectedProvider?: string) => void;
  setText: (text: string) => void;
  getTools: () => ChatDraftTools;
  setTools: (tools: ChatDraftTools) => void;
  getAttachments: () => ChatAttachment[];
  setAttachments: (attachments: ChatAttachment[]) => void;
  focus: () => void;
  destroy: () => void;
}

export const createChatComposer = (options: ChatComposerOptions): ChatComposerHandle => {
  const element = document.createElement('form');
  element.setAttribute('data-blok-chat-composer', '');
  element.setAttribute('aria-label', 'Message à l’assistant');
  const root = createRoot(element);
  const input = createRef<HTMLTextAreaElement>();
  const picker = createRef<HTMLInputElement>();
  const trigger = createRef<HTMLButtonElement>();
  const addTrigger = createRef<HTMLButtonElement>();
  let tools: ChatDraftTools = {};
  const approvalTrigger = createRef<HTMLButtonElement>();
  const submit = createRef<HTMLButtonElement>();
  const labelId = 'blok-chat-model-' + crypto.randomUUID();
  let providers = options.providers;
  let selected = options.selectedProvider ?? '';
  const availableSkills = () => options.getSkills?.(selected) ?? options.skills ?? [];
  let running = false;
  let hasText = false;
  let destroyed = false;
  let menu: PopoverDesktop | null = null;

  let attachments: ChatAttachment[] = [];
  let error = '';
  let reading = false;
  let revision = 0;
  const setAttachments = (next: ChatAttachment[]) => {
    revision++;
    attachments = next;
    error = '';
    reading = false;
    render();
  };
  const add = async (files: File[]) => {
    if (!options.acceptAttachments || running || reading || !files.length) return;
    const version = revision;
    reading = true;
    error = '';
    render();
    try {
      const batch = await readAttachments(files, attachments);
      if (version === revision) attachments = [...attachments, ...batch];
    } catch (cause) {
      if (version === revision) error = cause instanceof Error ? cause.message : 'Image illisible.';
    } finally {
      if (!destroyed && version === revision) { reading = false; render(); }
    }
  };
  const isFileDrag = (e: DragEvent) => options.acceptAttachments && Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const dragOver = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    element.toggleAttribute('data-image-over', !running && !reading);
  };
  element.addEventListener('dragover', dragOver);
  element.addEventListener('dragleave', e => {
    if (!(e.relatedTarget instanceof Node) || !element.contains(e.relatedTarget)) element.removeAttribute('data-image-over');
  });
  element.addEventListener('drop', e => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    element.removeAttribute('data-image-over');
    void add(Array.from(e.dataTransfer!.files));
  });
  element.addEventListener('paste', e => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (options.acceptAttachments && files.length) { e.preventDefault(); void add(files); }
  });

  const syncInput = () => {
    const field = input.current!;
    field.style.height = 'auto';
    field.style.height = Math.max(52, Math.min(field.scrollHeight, 144)) + 'px';
    field.style.overflowY = field.scrollHeight > 144 ? 'auto' : 'hidden';
    const next = Boolean(field.value.trim());
    if (hasText !== next) { hasText = next; render(); }
  };
  const setText = (text: string) => { input.current!.value = text; syncInput(); };
  const approvals = [
    {id:'always', label:'Toujours demander', description:'Demander avant chaque série de modifications dans l’éditeur.'},
    {id:'review', label:'Examiner pour moi', description:'Demander pour les actions sensibles, comme changer un partage.'},
    {id:'skip', label:'Ignorer toutes les approbations', description:'Indisponible dans Blok.'},
  ] as const;
  const openAddMenu = () => {
    if (destroyed || running || reading) return;
    if (menu?.isShown) { menu.hide(); return; }
    const button = addTrigger.current!;
    const skills = availableSkills();
    const openSkills = () => {
      if (destroyed || running || !button.isConnected) return;
      const list = new PopoverDesktop({
        trigger:button, contextLabel:'Skills', searchable:true, width:'min(300px, calc(100vw - 24px))',
        messages:{search:'Rechercher une skill…', nothingFound:'Aucune skill trouvée'},
        items:skills.map(skill => ({name:skill.id, title:skill.label, closeOnActivate:true,
          onActivate:() => { tools = {...tools, skill:skill.id}; render(); }})),
      });
      showMenu(list, button, 'Skills');
    };
    const canSearch = options.supportsWebSearch?.(selected);
    const popover = new PopoverDesktop({
      trigger:button, class:'blok-chat-add-menu', searchable:false, autoFocusFirstItem:false,
      width:'min(266px, calc(100vw - 24px))',
      items:[
        {name:'files', title:'Ajouter des photos et des fichiers', icon:IconPaperclip20, closeOnActivate:true,
          onActivate:() => picker.current?.click()},
        ...(skills.length ? [{name:'skills', title:'Skills', icon:IconLibrary20, chevron:true, closeOnActivate:true,
          onActivate:() => queueMicrotask(openSkills)}] : []),
        ...(canSearch ? [{name:'web', title:'Recherche web', icon:IconGlobe20, toggle:true,
          isActive:() => !!tools.web, trailingIcon:'<span aria-hidden="true" data-chat-web-switch="' + (tools.web ? 'on' : 'off') + '"></span>',
          closeOnActivate:true, onActivate:() => { tools = {...tools, web:!tools.web}; render(); }}] : []),
      ],
    });
    showMenu(popover, button, 'Ajouter au message', 'files');
  };
  const openApprovals = () => {
    const approval = options.approval;
    if (!approval || running || destroyed) return;
    if (menu?.isShown) { menu.hide(); return; }
    const button = approvalTrigger.current!;
    const picked = approval.read();
    const popover = new PopoverDesktop({
      trigger: button, class:'blok-chat-approval-menu', searchable:false, autoFocusFirstItem:false,
      contextLabel:'Quand demander votre approbation dans l’éditeur ?',
      width:'min(340px, calc(100vw - 24px))',
      items:approvals.map(({id, label, description}) => ({
        name:id, title:label, description, toggle:labelId, isDisabled:id === 'skip',
        isActive:() => picked === id, trailingIcon:picked === id ? IconCheck20 : undefined,
        closeOnActivate:true, onActivate:() => { if (id !== 'skip') approval.write(id); },
      })),
    });
    showMenu(popover, button, 'Approbations', picked);
  };
  const openModels = (last = false) => {
    if (destroyed || !providers.length) return;
    if (menu?.isShown) { menu.hide(); return; }
    const searchable = providers.length > 8;
    const button = trigger.current!;
    const popover = new PopoverDesktop({
      trigger: button, class:'blok-chat-provider-menu', searchable,
      messages:{search:'Rechercher un modèle…'}, width:'auto', minWidth:'240px', autoFocusFirstItem:searchable,
      items:providers.map(item => ({name:item.id, title:item.label, toggle:labelId,
        isActive:() => selected === item.id, trailingIcon:selected === item.id ? IconCheck20 : undefined,
        closeOnActivate:true, onActivate:() => { selected = item.id; options.onProviderChange?.(item.id); render(); },
      })),
    });
    popover.getElement().setAttribute('data-blok-chat-model-menu', '');
    showMenu(popover, button, 'Modèles IA', searchable ? undefined : last ? providers[providers.length - 1].id : selected);
  };
  const showMenu = (popover: PopoverDesktop, button: HTMLButtonElement, name: string, initial?: string) => {
    menu = popover;
    const surface = popover.getElement();
    surface.id = labelId + '-menu';
    surface.setAttribute('aria-label', name);
    const style = getComputedStyle(button);
    for (let i = 0; i < style.length; i++) {
      const token = style.item(i);
      if (token.startsWith('--blok-')) surface.style.setProperty(token, style.getPropertyValue(token));
    }
    popover.on(PopoverEvent.Closed, () => {
      if (menu !== popover) return;
      menu = null;
      if (!destroyed) {
        render();
        if (button.isConnected) button.focus();
      }
      queueMicrotask(() => popover.destroy());
    });
    render();
    popover.show();
    if (initial) popover.focusItemByName(initial);
  };
  function render() {
    const skill = availableSkills().find(item => item.id === tools.skill);
    const webUnavailable = !!tools.web && !options.supportsWebSearch?.(selected);
    const label = providers.find(item => item.id === selected)?.label ?? 'Choisir un modèle';
    flushSync(() => root.render(<>
      {attachments.length > 0 && <div data-blok-chat-images="">{attachments.map((item, i) =>
        <AttachmentPreview key={i} item={item} disabled={reading} remove={() => setAttachments(attachments.filter((_, index) => index !== i))}/>)}</div>}
      {(skill || tools.web) && <div data-blok-chat-tool-chips="">
        {skill && <button type="button" aria-label={'Retirer la skill ' + skill.label} onClick={() => {
          tools = {...tools, skill:undefined}; render(); input.current?.focus();
        }}>{skill.label}<Icon icon={X} size={12}/></button>}
        {tools.web && <button type="button" aria-label="Retirer la recherche web" onClick={() => {
          tools = {...tools, web:false}; render(); input.current?.focus();
        }}>{webUnavailable ? 'Recherche web indisponible' : 'Recherche web'}<Icon icon={X} size={12}/></button>}
      </div>}
      {reading && <small role="status">Préparation des pièces jointes…</small>}
      {error && <small role="alert">{error}</small>}
      <textarea ref={input} aria-label="Demander à l’assistant" placeholder="Demander à l’assistant…" rows={2}
        disabled={running} onInput={syncInput} onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          if (element.ownerDocument.documentElement.hasAttribute('data-blok-chat-enter-newline') && !event.metaKey && !event.ctrlKey) return;
          event.preventDefault();
          if (!submit.current?.disabled) element.requestSubmit();
        }}/>
      <div data-blok-chat-composer-controls="">
        {options.acceptAttachments && <><input hidden ref={picker} type="file" accept={fileAccept} multiple onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void add(files);
        }}/><button type="button" ref={addTrigger} data-blok-chat-attach="" aria-label="Ajouter au message" title="Ajouter au message" aria-haspopup="menu" aria-expanded={['Ajouter au message', 'Skills'].includes(menu?.getElement().getAttribute('aria-label') ?? '')} disabled={running || reading}
          onClick={openAddMenu} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openAddMenu(); } }}><Icon icon={Plus} size={18}/></button></>}
        {options.approval && <button type="button" ref={approvalTrigger} data-blok-chat-approvals=""
          disabled={running} aria-haspopup="menu" aria-expanded={!!menu && menu.getElement().getAttribute('aria-label') === 'Approbations'}
          onClick={openApprovals} onKeyDown={event => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); openApprovals(); }
          }}>{options.approval.read() === 'always' ? 'Toujours demander' : 'Examiner pour moi'}</button>}
        {!options.hideProviderPicker && <span data-blok-chat-provider="">
          <button type="button" ref={trigger} value={selected} disabled={!providers.length}
            data-blok-chat-provider-trigger="" title={label} aria-label="Moteur IA" aria-describedby={labelId}
            aria-haspopup="menu" aria-expanded={!!menu && menu.getElement().hasAttribute('data-blok-chat-model-menu')} aria-controls={menu?.getElement().hasAttribute('data-blok-chat-model-menu') ? labelId + '-menu' : undefined}
            onClick={() => openModels()} onKeyDown={event => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault(); openModels(event.key === 'ArrowUp');
              }
            }}><span id={labelId}>{label}</span></button>
          <Icon icon={ChevronDown} size={14}/>
        </span>}
        <button ref={submit} type="submit" data-blok-chat-submit="" aria-label={running ? 'Arrêter la réponse' : options.sendLabel ?? 'Envoyer'}
          disabled={running ? !options.onStop : reading || webUnavailable || (!hasText && !skill && !attachments.length) || !providers.length}><Icon icon={running ? Square : ArrowUp} size={running ? 12 : 16}/></button>
      </div>
    </>));
  }
  const setProviders = (next: readonly ChatProvider[], preferred = selected) => {
    menu?.hide();
    providers = next;
    selected = next.some(item => item.id === preferred) ? preferred : next[0]?.id ?? '';
    render();
  };
  const onSubmit = (event: Event) => {
    event.preventDefault();
    if (running) { options.onStop?.(); return; }
    const skill = availableSkills().find(item => item.id === tools.skill);
    if (tools.skill && !skill) {
      tools = {...tools, skill:undefined};
      error = 'Ce skill n’est plus disponible dans le sélecteur. Choisissez une nouvelle action.';
      render();
      return;
    }
    const message = input.current!.value.trim() || skill?.label || '';
    if (tools.web && !options.supportsWebSearch?.(selected)) return;
    if (reading || !selected || (!message && !attachments.length)) return;
    error = '';
    if (attachments.length) {
      let prompt = message || 'Analyse les fichiers joints.';
      if (!message && attachments.every(item => item.kind === 'image'))
        prompt = attachments.length === 1 ? 'Décris cette image.' : 'Décris ces images.';
      options.onSend(prompt, selected, attachments);
      setAttachments([]);
    } else options.onSend(message, selected);
    tools = {};
    setText('');
    render();
  };
  element.addEventListener('submit', onSubmit);
  setProviders(providers);
  syncInput();
  return {
    element, field: input.current!, submit: submit.current!, setText, setProviders,
    getTools:() => ({...tools}),
    setTools(next) { tools = {...next}; render(); },
    getAttachments: () => attachments, setAttachments,
    focus: () => input.current?.focus(),
    setRunning(next) {
      if (running === next) return;
      running = next;
      element.toggleAttribute('data-running', next);
      render();
    },
    destroy() {
      destroyed = true;
      revision++;
      menu?.destroy();
      menu = null;
      element.removeEventListener('submit', onSubmit);
      root.unmount();
    },
  };
};
