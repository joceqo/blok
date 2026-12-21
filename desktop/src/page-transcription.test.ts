import { afterEach, expect, it, vi } from 'vitest';
import { createPageTranscription } from './page-transcription';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows real partial results and saves each finalized segment once across a pause and navigation', async () => {
  vi.useFakeTimers();
  let segment = 0;
  let finishing = false;
  const invoke = vi.fn(async (_command: string, { operation }: { operation: string }) => {
    if (operation === 'start') {
      segment++;
      finishing = false;
      return { phase: 'starting' };
    }
    if (operation === 'stop') {
      finishing = true;
      return { phase: 'finishing' };
    }
    return finishing
      ? { phase: 'done', text: 'Phrase ' + segment }
      : { phase: 'listening', text: 'Phrase', level: 75 };
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  const save = vi.fn();
  const recording = createPageTranscription(save, () => {});
  const [pause, stop] = recording.element.querySelectorAll<HTMLButtonElement>('.blok-speech-controls > button');
  expect(invoke).not.toHaveBeenCalled();
  recording.start();
  await vi.advanceTimersByTimeAsync(160);
  expect(recording.element.querySelector('p')?.textContent).toBe('Phrase');
  const bars = recording.element.querySelectorAll('i');
  expect(bars).toHaveLength(13);
  expect(parseFloat(bars[12].style.height)).toBeGreaterThan(3);
  expect(save).not.toHaveBeenCalled();
  const views = recording.element.querySelectorAll<HTMLButtonElement>('.blok-speech-views button');
  expect(recording.element.dataset.view).toBe('notes');
  views[1].click();
  expect(recording.element.dataset.view).toBe('transcript');
  pause.click();
  await vi.advanceTimersByTimeAsync(160);
  expect(recording.visible).toBe(true);
  expect(recording.element.hasAttribute('data-running')).toBe(false);
  expect(save.mock.calls).toEqual([['Phrase 1', expect.any(Number)]]);
  pause.click();
  await vi.advanceTimersByTimeAsync(160);
  stop.click();
  const navigation = recording.finalize();
  await vi.advanceTimersByTimeAsync(160);
  await navigation;
  expect(save.mock.calls).toEqual([['Phrase 1', expect.any(Number)], ['Phrase 2', expect.any(Number)]]);
  expect(recording.visible).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('surfaces microphone permission failures and closes without inserting a paragraph', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: async () => ({ phase: 'error', message: 'Microphone refusé' }),
  });
  const save = vi.fn();
  const recording = createPageTranscription(save, () => {});
  recording.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(recording.element.querySelector('[role=status]')?.textContent).toBe('Microphone refusé');
  recording.element.querySelectorAll<HTMLButtonElement>('.blok-speech-controls > button')[1].click();
  expect(recording.visible).toBe(false);
  expect(save).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('finishes the current language before restarting and keeps the draft when switching views', async () => {
  vi.useFakeTimers();
  localStorage.removeItem('blok:desktop:speech-language');
  const starts: string[] = [];
  const saves: string[] = [];
  let finishing = false;
  const invoke = vi.fn(async (_command: string, {operation, language}: {operation: string; language: string}) => {
    if (operation === 'start') { starts.push(language); finishing = false; }
    if (operation === 'stop') { finishing = true; return {phase: 'finishing'}; }
    return {phase: finishing ? 'done' : 'listening', text: starts.length === 1 ? 'Bonjour' : 'Good morning'};
  });
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  const recording = createPageTranscription(text => saves.push(text), () => {});
  recording.start();
  await vi.advanceTimersByTimeAsync(160);
  const picker = recording.element.querySelector('select')!;
  expect(starts).toEqual(['fr-FR']);
  picker.value = 'en-US';
  picker.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(320);
  expect(starts).toEqual(['fr-FR', 'en-US']);
  expect(saves).toEqual(['Bonjour']);
  recording.element.querySelectorAll<HTMLButtonElement>('.blok-speech-views button')[1].click();
  expect(recording.element.querySelector('li')?.textContent).toContain('Bonjour');
  expect(recording.element.querySelector('p')?.textContent).toBe('Good morning');
  const done = recording.finalize();
  await vi.advanceTimersByTimeAsync(320);
  await done;
  expect(saves).toEqual(['Bonjour', 'Good morning']);
  expect(createPageTranscription(vi.fn(), vi.fn()).element.querySelector('select')?.value).toBe('en-US');
  localStorage.removeItem('blok:desktop:speech-language');
});

it('drains segments recorded in the background and honours a palette stop without reopening the microphone', async () => {
  vi.useFakeTimers();
  const invoke = vi.fn()
    .mockResolvedValueOnce({phase: 'listening', segments: [], text: 'Brouillon'})
    .mockResolvedValueOnce({phase: 'paused', segments: [{at: 1000, text: 'Bonjour.'}], text: ''})
    .mockResolvedValueOnce({phase: 'listening', segments: [], segmentAt: 2000, text: 'Suite'})
    .mockResolvedValueOnce({phase: 'done', stoppedByUser: true, segments: [], segmentAt: 2000, text: 'Suite.'});
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  const save = vi.fn();
  const recording = createPageTranscription(save, () => {});
  recording.start();
  await vi.advanceTimersByTimeAsync(160);
  expect(recording.element.querySelector('[role=status]')?.textContent).toBe('En pause');
  const resume = recording.element.querySelector<HTMLButtonElement>('.blok-speech-controls > button')!;
  expect(resume.getAttribute('aria-label')).toBe('Reprendre');
  resume.click();
  await vi.advanceTimersByTimeAsync(160);
  expect(invoke.mock.calls.map(([, args]) => args.operation)).toEqual(['start', 'poll', 'resume', 'poll']);
  expect(save.mock.calls).toEqual([['Bonjour.', 1000], ['Suite.', 2000]]);
  expect(recording.visible).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});


it('keeps the meeting and its earlier words across a silent interval', async () => {
  vi.useFakeTimers();
  const invoke = vi.fn()
    .mockResolvedValueOnce({phase: 'listening', segments: [], text: 'Premier'})
    .mockResolvedValueOnce({phase: 'listening', segments: [{at: 1000, text: 'Premier point.'}], text: ''})
    .mockResolvedValueOnce({phase: 'listening', segments: [], text: '', level: 0})
    .mockResolvedValueOnce({phase: 'listening', segments: [], text: 'Suite', segmentAt: 9000})
    .mockResolvedValueOnce({phase: 'done', segments: [{at: 9000, text: 'Suite.'}], text: ''});
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke});
  const save = vi.fn();
  const started = vi.fn();
  const recording = createPageTranscription(save, () => {}, started);
  recording.start();
  await vi.advanceTimersByTimeAsync(450);
  expect(recording.element.querySelector('li')?.textContent).toContain('Premier point.');
  expect(recording.element.querySelector('p')?.textContent).toBe('Suite');
  await recording.finalize();
  expect(save.mock.calls).toEqual([['Premier point.', 1000], ['Suite.', 9000]]);
  expect(started).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls.map(([, args]) => args.operation)).toEqual(['start', 'poll', 'poll', 'poll', 'stop']);
});

it('keeps one MP3 across language changes and supports playback, export and deletion after reopening', async () => {
  vi.useFakeTimers();
  const historyKey = 'blok:desktop:speech-mp3:audio-page';
  localStorage.removeItem(historyKey);
  const operations: string[] = [];
  let recordedKey = '';
  const invoke = vi.fn(async (_: string, args: {operation: string; key: string}) => {
    operations.push(args.operation);
    if (args.operation === 'start-mp3') recordedKey = args.key;
    expect(args.key).toBe(recordedKey);
    if (args.operation === 'stop') return {phase: 'done', audioSaved: true, segments: []};
    if (args.operation === 'play-mp3') return {phase: 'done', path: '/recordings/test.mp3'};
    if (args.operation === 'export-mp3') return {phase: 'done', cancelled: true};
    if (args.operation === 'delete-mp3') return {phase: 'done'};
    return {phase: args.operation === 'pause' ? 'paused' : 'listening', segments: []};
  });
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke, convertFileSrc: () => 'asset://localhost/test.mp3'});
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const recording = createPageTranscription(vi.fn(), vi.fn(), undefined, 'audio-page');
  recording.start(true);
  await vi.advanceTimersByTimeAsync(0);
  recording.element.querySelector('select')!.dispatchEvent(new Event('change'));
  await vi.advanceTimersByTimeAsync(0);
  await recording.finalize();
  const reopened = createPageTranscription(vi.fn(), vi.fn(), undefined, 'audio-page');
  expect(reopened.files.hidden).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(reopened.files.querySelector('audio')!.src).toBe('asset://localhost/test.mp3');
  const [exportFile, remove] = reopened.files.querySelectorAll('button');
  exportFile.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(reopened.files.querySelector('[role=status]')!.textContent).toBe('');
  expect(reopened.files.querySelector('audio')).not.toBeNull();
  remove.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(reopened.files.hidden).toBe(true);
  expect(createPageTranscription(vi.fn(), vi.fn(), undefined, 'audio-page').files.hidden).toBe(true);
  expect(operations).toEqual(['start-mp3', 'pause', 'resume', 'stop', 'play-mp3', 'play-mp3', 'export-mp3', 'delete-mp3']);
  load.mockRestore();
  localStorage.removeItem(historyKey);
});


it('preserves the recording after a failed deletion and reports a successful export', async () => {
  const historyKey = 'blok:desktop:speech-mp3:retry-page';
  localStorage.setItem(historyKey, JSON.stringify([{key: crypto.randomUUID(), at: 1}]));
  vi.stubGlobal('__TAURI_INTERNALS__', {
    convertFileSrc: () => 'asset://localhost/test.mp3',
    invoke: async (_command: string, {operation}: {operation: string}) => {
      if (operation === 'play-mp3') return {phase: 'done', path: '/recordings/test.mp3'};
      if (operation === 'export-mp3') return {phase: 'done'};
      return {phase: 'error', message: 'Corbeille indisponible'};
    },
  });
  const recording = createPageTranscription(vi.fn(), vi.fn(), undefined, 'retry-page');
  const [exportFile, remove] = recording.files.querySelectorAll('button');
  remove.click();
  await vi.waitFor(() => expect(recording.files.textContent).toContain('Corbeille indisponible'));
  expect(JSON.parse(localStorage.getItem(historyKey)!)).toHaveLength(1);
  exportFile.click();
  await vi.waitFor(() => expect(recording.files.textContent).toContain('MP3 exporté'));
  localStorage.removeItem(historyKey);
});
