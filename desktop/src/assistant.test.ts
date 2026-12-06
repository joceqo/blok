import { describe, expect, it, vi } from 'vitest';
import { askAssistant, bindAssistantButton, createAssistantButton, createWorkspaceAssistant, nativeAgentModel } from './assistant';
import { localSkillModeKey, skillSelectionKey } from './library-skill-preferences';
import { workspaceKey, type WorkspaceRef } from './workspace-registry';

describe('desktop AI trigger', () => {
  it('returns the launcher when the floating panel is minimized', async () => {
    const panel = document.createElement('div');
    panel.hidden = true;
    panel.setAttribute('data-blok-agent-mode', 'floating');
    const button = createAssistantButton(() => { panel.hidden = !panel.hidden; });
    const observer = bindAssistantButton(button, panel);

    expect(button.hidden).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Ouvrir l’assistant IA');
    button.click();
    await Promise.resolve();
    expect(button.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Fermer l’assistant IA');
    panel.hidden = true;
    await Promise.resolve();
    expect(button.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('false');

    panel.hidden = false;
    panel.setAttribute('data-blok-agent-mode', 'full');
    await Promise.resolve();
    expect(button.hidden).toBe(true);
    observer.disconnect();
  });
});

describe('desktop AI trigger outside a page', () => {
  /** The shell the button lives in, in the view the workspace is showing */
  const shellShowing = (mode?: string) => {
    const shell = document.createElement('div');
    if (mode) shell.setAttribute(mode, '');
    return shell;
  };

  it('stays away from the views that have no page to ask about', async () => {
    const panel = document.createElement('div');
    panel.hidden = true;
    const button = createAssistantButton(() => {});
    const shell = shellShowing('data-calendar-mode');
    const observer = bindAssistantButton(button, panel, shell);

    expect(button.hidden).toBe(true);

    // Back on a page, it is offered again
    shell.removeAttribute('data-calendar-mode');
    await Promise.resolve();
    expect(button.hidden).toBe(false);

    shell.setAttribute('data-library-mode', '');
    await Promise.resolve();
    expect(button.hidden).toBe(true);
    observer.disconnect();
  });

  it('is offered on a page, as it always was', () => {
    const panel = document.createElement('div');
    panel.hidden = true;
    const button = createAssistantButton(() => {});
    const observer = bindAssistantButton(button, panel, shellShowing());

    expect(button.hidden).toBe(false);
    observer.disconnect();
  });
});

describe('desktop AI request', () => {
  it('offers the selected local variants to CLI chat and honors the global mode', async () => {
    const ref: WorkspaceRef = {kind:'local', id:'local-skills-test', name:'Local skills'};
    const selection = skillSelectionKey(workspaceKey(ref));
    localStorage.setItem(selection, JSON.stringify(['review']));
    const file = (id: string, dir: string, markdown: string) => ({id, path:`/${dir}/${id}/SKILL.md`, agents:['Codex'], markdown});
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'list_local_skill_files') return [file('review', 'codex', '# Review A'),
        file('review', 'claude', '# Review B'), file('notes', 'codex', '# Notes')];
      if (command === 'agent_provider_status') return {provider:args?.provider, installed:true, connected:true, version:'1'};
      if (command === 'ai_local_status') return {configured:false, model:''};
      throw new Error(command);
    }) });

    try {
      const assistant = createWorkspaceAssistant(ref);
      await assistant.listProviders(new AbortController().signal);
      const local = (provider: string) => assistant.getSkills(provider).filter(skill => skill.id.startsWith('local-skill:'));
      expect(local('codex').map(skill => skill.label)).toEqual(['review · variante 1', 'review · variante 2']);
      expect(local('claude')[1]?.prompt).toContain('# Review B');
      expect(local('openai:test')).toEqual([]);
      localStorage.setItem(localSkillModeKey, 'all');
      expect(local('codex')).toHaveLength(3);
      localStorage.setItem(localSkillModeKey, 'paused');
      expect(local('codex')).toEqual([]);
      localStorage.setItem(localSkillModeKey, 'selected');
      expect(local('codex')).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem(selection);
      localStorage.removeItem(localSkillModeKey);
    }
  });

  it.each(['codex','claude'])('passes an explicit web choice through to %s only for that request', async provider => {
    const invoke = vi.fn(async (_command:string, _args?: Record<string,unknown>) => 'Réponse');
    vi.stubGlobal('__TAURI_INTERNALS__', {transformCallback:() => 1, invoke});
    try {
      const adapter = createWorkspaceAssistant({kind:'local', id:'test', name:'Test'});
      expect(adapter.supportsWebSearch(provider)).toBe(true);
      expect(adapter.supportsWebSearch('openai:test')).toBe(false);
      const request = {system:'', messages:[], tools:[], signal:new AbortController().signal};
      await adapter.modelFor(provider, vi.fn(), true)(request);
      await adapter.modelFor(provider, vi.fn())(request);
      const asks = invoke.mock.calls.filter(([command]) => command === 'agent_ask');
      expect(asks.map(([, args]) => args?.webSearch)).toEqual([true, undefined]);
    } finally { vi.unstubAllGlobals(); }
  });
  it('sends cancellation to Tauri for the active CLI process', async () => {
    const previous = (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    const calls: { command: string; args: Record<string, unknown> | undefined }[] = [];
    let rejectAsk: ((error: Error) => void) | undefined;

    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: (command: string, args?: Record<string, unknown>) => {
          calls.push({ command, args });
          if (command === 'agent_ask') return new Promise<string>((_resolve, reject) => { rejectAsk = reject; });
          if (command === 'agent_cancel') {
            rejectAsk?.(new Error('Réponse arrêtée'));
            return Promise.resolve();
          }
          return Promise.reject(new Error(`Unexpected command: ${command}`));
        },
      },
    });

    try {
      const controller = new AbortController();
      const request = askAssistant('codex', 'Bonjour', '', undefined, controller.signal);

      controller.abort();
      await expect(request).rejects.toThrow('Réponse arrêtée');
      expect(calls.map((call) => call.command)).toEqual(['agent_ask', 'agent_cancel']);
      expect(calls[1]?.args?.runId).toBe(calls[0]?.args?.runId);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
      else Object.assign(window, { __TAURI_INTERNALS__: previous });
    }
  });
});

describe('what the turn did, versus the same moment reported again', () => {
  it('records a deed and leaves a heartbeat to the live line', async () => {
    const previous = (window as unknown as {__TAURI_INTERNALS__?: unknown}).__TAURI_INTERNALS__;
    let channel: {onmessage?: (event: {phase: string}) => void} | undefined;
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        // A Channel registers itself through the host before invoke sees it.
        transformCallback: () => 1,
        invoke: (command: string, args?: Record<string, unknown>) => {
          if (command !== 'agent_ask') return Promise.reject(new Error(command));
          channel = args?.onProgress as typeof channel;
          return Promise.resolve('Réponse');
        },
      },
    });
    try {
      const seen: [string, string | undefined][] = [];
      const answer = askAssistant('codex', 'Question', '', (status, kind) => seen.push([status, kind]));
      await vi.waitFor(() => expect(channel?.onmessage).toBeTypeOf('function'));
      for (const phase of ['checking', 'starting', 'thinking', 'responding', 'web_search', 'command', 'tool']) {
        channel!.onmessage!({phase});
      }
      await answer;
      expect(seen.map(([, kind]) => kind)).toEqual(
        ['beat', 'beat', 'beat', 'beat', 'deed', 'deed', 'deed']);
      expect(seen.find(([, kind]) => kind === 'deed')?.[0]).toBe('Recherche sur le Web…');
    } finally {
      if (previous === undefined) Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
      else Object.assign(window, {__TAURI_INTERNALS__: previous});
    }
  });
});

describe('the answer as it is written', () => {
  it('passes each draft on as the whole answer so far', async () => {
    const previous = (window as unknown as {__TAURI_INTERNALS__?: unknown}).__TAURI_INTERNALS__;
    let draft: {onmessage?: (event: {text: string}) => void} | undefined;
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: (command: string, args?: Record<string, unknown>) => {
          if (command !== 'agent_ask') return Promise.reject(new Error(command));
          draft = args?.onDraft as typeof draft;
          return Promise.resolve('Cette page décrit le sommaire flottant.');
        },
      },
    });
    try {
      const seen: string[] = [];
      const model = nativeAgentModel('codex');
      const answer = model({system: 'S', messages: [{role: 'user', content: 'Q'}], tools: [],
        signal: new AbortController().signal,
        onStream: (event) => { if (event.type === 'text') seen.push(event.text); }});
      await vi.waitFor(() => expect(draft?.onmessage).toBeTypeOf('function'));
      draft!.onmessage!({text: 'Cette page décrit'});
      draft!.onmessage!({text: 'Cette page décrit le sommaire flottant.'});
      expect(await answer).toMatchObject({content: [{type: 'text', text: 'Cette page décrit le sommaire flottant.'}]});
      expect(seen).toEqual(['Cette page décrit', 'Cette page décrit le sommaire flottant.']);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
      else Object.assign(window, {__TAURI_INTERNALS__: previous});
    }
  });
});
