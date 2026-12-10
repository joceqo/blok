import { expect, it, vi } from 'vitest';
import type { Blok } from '@bloklabs/core/full';
import { meetingNotesTool, mountPageStarters } from './page-starters';

it('records from a chosen meeting in a populated page and appends its words there', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const invoke = vi.fn(async (_: string, {operation}: {operation: string}) => operation === 'stop'
    ? {phase: 'done', text: '', segments: [{at: 1000, text: 'Point décidé.'}]}
    : {phase: 'listening', text: '', segments: []});
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  const canvas = document.body.appendChild(document.createElement('main'));
  const holder = canvas.appendChild(document.createElement('article'));
  const redactor = holder.appendChild(document.createElement('div'));
  redactor.setAttribute('data-blok-redactor', '');
  const block = {id: 'meeting-2', holder: redactor.appendChild(document.createElement('div'))};
  const insertAt = vi.fn();
  const editor = {
    blocks: {getBlocksCount: () => 3, getById: (id: string) => id === block.id ? block : undefined, insertAt},
    title: {get: () => 'Ma page existante'}, readOnly: {isEnabled: false},
  } as unknown as Blok;
  const starters = mountPageStarters(canvas, holder, editor, () => true, false);
  try {
    expect(document.body.hasAttribute('data-desktop-page-starters')).toBe(false);
    const tool = meetingNotesTool(starters.startInBlock);
    const entry = tool.toolbox.find(item => item.name === 'meeting-notes');
    expect(entry?.searchTerms).toContain('record');
    expect(entry?.data?.meetingNotes).toBe(true);
    const controls = block.holder.appendChild(tool.config.meetingNotes.renderControls(block.id));
    expect(invoke).not.toHaveBeenCalled();
    controls.querySelector('button')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(controls.querySelector('.blok-page-transcription[data-running]')).toBeTruthy();
    expect(document.body.hasAttribute('data-desktop-page-starters')).toBe(true);
    await starters.finalize();
    expect(document.body.hasAttribute('data-desktop-page-starters')).toBe(false);
    expect(invoke.mock.calls.map(([, args]) => args.operation)).toEqual(['start', 'stop']);
    expect(insertAt).toHaveBeenCalledExactlyOnceWith('paragraph', {text: expect.stringContaining('Point décidé.')},
      {parentId: block.id, position: 'end'});
  } finally {
    starters.destroy();
    canvas.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('rouvre une page et offre ses enregistrements passés à l’écoute', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const invoke = vi.fn(async (_: string, {operation}: {operation: string}) => operation === 'play-mp3'
    ? {phase: 'done', path: '/Users/x/Library/Application Support/dev.notiooon.blok/recordings/Blok-abc.mp3'}
    : {phase: 'done'});
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke, convertFileSrc: (path: string) => 'blok-asset://' + path});
  localStorage.setItem('blok:desktop:speech-mp3:igy', JSON.stringify([{key: 'abc', at: 1796496467607}]));
  const canvas = document.body.appendChild(document.createElement('main'));
  const holder = canvas.appendChild(document.createElement('article'));
  const redactor = holder.appendChild(document.createElement('div'));
  redactor.setAttribute('data-blok-redactor', '');
  const editor = {
    blocks: {getBlocksCount: () => 3, getById: () => undefined, insertAt: vi.fn()},
    title: {get: () => 'igy'}, readOnly: {isEnabled: false},
  } as unknown as Blok;
  const starters = mountPageStarters(canvas, holder, editor, () => true, false, undefined, 'igy');
  try {
    await vi.advanceTimersByTimeAsync(0);
    const panel = canvas.querySelector<HTMLElement>('.blok-speech-files');

    expect(panel, 'le panneau des enregistrements doit être dans la page').toBeTruthy();
    expect(panel?.hidden, 'et visible dès qu’il y a un enregistrement').toBe(false);
    expect(panel?.querySelectorAll('audio')).toHaveLength(1);
    expect(panel?.querySelector('audio')?.getAttribute('src')).toContain('Blok-abc.mp3');
  } finally {
    starters.destroy();
    localStorage.removeItem('blok:desktop:speech-mp3:igy');
    canvas.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('garde les enregistrements atteignables quand l’éditeur se pose après les starters', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const invoke = vi.fn(async (_: string, {operation}: {operation: string}) => operation === 'play-mp3'
    ? {phase: 'done', path: '/recordings/Blok-abc.mp3'} : {phase: 'done'});
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke, convertFileSrc: (path: string) => 'blok-asset://' + path});
  localStorage.setItem('blok:desktop:speech-mp3:igy', JSON.stringify([{key: 'abc', at: 1796496467607}]));
  const canvas = document.body.appendChild(document.createElement('main'));
  const holder = canvas.appendChild(document.createElement('article'));
  const editor = {
    blocks: {getBlocksCount: () => 3, getById: () => undefined, insertAt: vi.fn()},
    title: {get: () => 'igy'}, readOnly: {isEnabled: false},
  } as unknown as Blok;
  // No redactor yet: the editor is still building when the page mounts its starters.
  const starters = mountPageStarters(canvas, holder, editor, () => true, false, undefined, 'igy');
  try {
    const redactor = holder.appendChild(document.createElement('div'));

    redactor.setAttribute('data-blok-redactor', '');
    await vi.advanceTimersByTimeAsync(50);

    const panel = canvas.querySelector<HTMLElement>('.blok-speech-files');

    if (!panel) throw new Error('le panneau des enregistrements doit être dans la page');

    expect(panel.isConnected, 'et toujours attaché après le rendu de l’éditeur').toBe(true);
    expect(panel.hidden).toBe(false);
    expect(panel.compareDocumentPosition(redactor) & Node.DOCUMENT_POSITION_FOLLOWING,
      'il doit précéder le contenu de la page, pas se perdre après').toBeTruthy();
  } finally {
    starters.destroy();
    localStorage.removeItem('blok:desktop:speech-mp3:igy');
    canvas.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
