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
