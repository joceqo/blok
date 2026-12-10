import { convertFileSrc } from '@tauri-apps/api/core';
import { Clock3, createElement, Download, FileAudio, Trash2, Mic, Pause, PencilLine, Play, RotateCcw, SlidersHorizontal, Square, X } from 'lucide';
import { nativeBridge } from './native-runtime';
import { shellLocale, shellText } from './shell-i18n';

type Phase = 'starting' | 'listening' | 'pausing' | 'paused' | 'finishing' | 'done' | 'error';
interface SpeechSnapshot { phase: Phase; audioSaved?: boolean; path?: string; cancelled?: boolean; text?: string; level?: number; message?: string; stoppedByUser?: boolean; segmentAt?: number; segments?: {text: string; at: number}[] }

export function canTranscribe(): boolean {
  return !!nativeBridge() && /Mac/.test(navigator.platform);
}

const glyph = (icon: typeof Mic) => createElement(icon, {width: '15', height: '15', 'aria-hidden': 'true'});

function iconButton(button: HTMLButtonElement, label: string, icon: typeof Mic) {
  if (button.title === label) return;
  button.title = label;
  button.setAttribute('aria-label', label);
  const image = glyph(icon);
  if (icon === Square || icon === Play || icon === Pause) image.setAttribute('fill', 'currentColor');
  button.replaceChildren(image);
}

export function createPageTranscription(save: (text: string, at: number) => void, changed: () => void,
  meetingStarted?: (date: Date) => void, audioPageKey?: string) {
  const element = document.createElement('section');
  element.className = 'blok-page-transcription';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  const files = document.createElement('div');
  files.className = 'blok-speech-files';
  files.hidden = true;
  const historyKey = audioPageKey && 'blok:desktop:speech-mp3:' + audioPageKey;
  type Recording = {key: string; at: number};
  function readHistory(): Recording[] {
    try {
      const entries: unknown = JSON.parse(historyKey && localStorage.getItem(historyKey) || '[]');
      return Array.isArray(entries) ? entries.filter(item => item && typeof item.key === 'string' && Number.isFinite(item.at)) : [];
    } catch { return []; }
  }
  function addFile(entry: Recording) {
    const row = document.createElement('section');
    const date = new Date(entry.at).toLocaleString(shellLocale(), {dateStyle: 'short', timeStyle: 'short'});
    const heading = document.createElement('div');
    heading.className = 'blok-speech-file-heading';
    const title = shellText('Enregistrement du {date}', {date});
    heading.append(glyph(FileAudio), title);
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'none';
    audio.setAttribute('aria-label', title);
    const feedback = document.createElement('span');
    feedback.setAttribute('role', 'status');
    const exportButton = document.createElement('button');
    const removeButton = document.createElement('button');
    exportButton.type = removeButton.type = 'button';
    exportButton.append(glyph(Download), shellText('Exporter en MP3'));
    iconButton(removeButton, shellText('Supprimer l’enregistrement'), Trash2);
    async function run(action: 'export-mp3' | 'delete-mp3') {
      exportButton.disabled = removeButton.disabled = true;
      feedback.textContent = '';
      try {
        const result = await invoke(entry.key, action);
        if (result.phase === 'error') throw new Error(result.message);
        if (action === 'delete-mp3') {
          audio.removeAttribute('src');
          audio.load();
          row.remove();
          files.hidden = !files.childElementCount;
          if (historyKey) localStorage.setItem(historyKey, JSON.stringify(readHistory().filter(file => file.key !== entry.key)));
        } else if (!result.cancelled) feedback.textContent = shellText('MP3 exporté');
      } catch (error) {
        feedback.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        exportButton.disabled = removeButton.disabled = false;
      }
    }
    exportButton.onclick = () => { void run('export-mp3'); };
    removeButton.onclick = () => { void run('delete-mp3'); };
    heading.append(exportButton, removeButton);
    row.append(heading, audio, feedback);
    files.append(row);
    files.hidden = false;
    // Grant access to this recording only. WebKit can stream and seek without
    // moving the whole meeting through the JavaScript bridge.
    void invoke(entry.key, 'play-mp3').then(result => {
      if (!row.parentNode) return;
      if (!result.path) throw new Error(shellText('Fichier MP3 introuvable sur ce Mac.'));
      audio.src = convertFileSrc(result.path);
    }).catch(() => { feedback.textContent = shellText('Fichier MP3 introuvable sur ce Mac.'); });
  }
  function fileSaved(entry: Recording) {
    const history = readHistory();
    if (history.some(file => file.key === entry.key)) return;
    try { if (historyKey) localStorage.setItem(historyKey, JSON.stringify([...history, entry])); } catch { /* The file remains in the local recordings directory. */ }
    addFile(entry);
  }
  const preview = document.createElement('p');
  const meter = document.createElement('span');
  meter.className = 'blok-speech-meter';
  meter.setAttribute('aria-hidden', 'true');
  const bars = Array.from({ length: 13 }, () => meter.appendChild(document.createElement('i')));
  const toggle = document.createElement('button');
  const stop = document.createElement('button');
  toggle.type = stop.type = 'button';
  iconButton(stop, shellText('Terminer'), Square);
  const controls = document.createElement('div');
  const notes = document.createElement('button');
  const transcript = document.createElement('button');
  notes.type = transcript.type = 'button';
  notes.append(glyph(PencilLine), shellText('Notes'));
  transcript.append(glyph(Mic), shellText('Transcription'));
  const stream = document.createElement('div');
  stream.className = 'blok-speech-stream';
  const segments = document.createElement('ol');
  stream.append(segments, preview);
  const showView = (text: boolean) => {
    element.dataset.view = text ? 'transcript' : 'notes';
    notes.setAttribute('aria-pressed', String(!text));
    transcript.setAttribute('aria-pressed', String(text));
    stream.hidden = !text;
  };
  notes.onclick = () => showView(false);
  transcript.onclick = () => showView(true);
  showView(false);

  const language = document.createElement('select');
  language.setAttribute('aria-label', shellText('Langue de dictée'));
  language.title = shellText('Langue de dictée');
  const locale = new Intl.Locale(shellLocale()).maximize();
  const defaultLanguage = [locale.language, locale.region].filter(Boolean).join('-');
  const supported = new Set([defaultLanguage, 'fr-FR', 'fr-CA', 'en-US', 'en-GB', 'de-DE', 'es-ES', 'it-IT', 'pt-BR', 'nl-NL', 'ja-JP']);
  const names = new Intl.DisplayNames([shellLocale()], {type:'language'});
  for (const code of supported) language.add(new Option(names.of(code) || code, code));
  const languageKey = 'blok:desktop:speech-language';
  let preferred: string | null = null;
  try { preferred = localStorage.getItem(languageKey); } catch { /* Session only. */ }
  language.value = preferred && supported.has(preferred) ? preferred : defaultLanguage;
  language.onchange = () => {
    try { localStorage.setItem(languageKey, language.value); } catch { /* Session only. */ }
    if (key && !paused && !stopping) {
      restartForLanguage = true;
      if (keepAudio && nativePause) request('pause');
      else void stopSegment();
    }
  };
  let segmentAt = 0;
  controls.className = 'blok-speech-controls';
  const tabs = document.createElement('div');
  tabs.className = 'blok-speech-views';
  tabs.append(notes, transcript);
  const dateLabel = document.createElement('div');
  dateLabel.className = 'blok-speech-date';
  const dateValue = document.createElement('time');
  dateLabel.append(glyph(Clock3), shellText('Date'), dateValue);
  const settings = document.createElement('details');
  settings.className = 'blok-speech-settings';
  const summary = document.createElement('summary');
  summary.title = shellText('Réglages de transcription');
  summary.setAttribute('aria-label', summary.title);
  summary.append(glyph(SlidersHorizontal));
  const options = document.createElement('div');
  const languageLabel = document.createElement('label');
  languageLabel.append(shellText('Langue de dictée'), language);
  const engine = document.createElement('span');
  engine.textContent = shellText('Reconnaissance Apple · sur ce Mac');
  options.append(languageLabel, engine);
  settings.append(summary, options);
  settings.onkeydown = event => {
    if (event.key === 'Escape' && settings.open) { settings.open = false; summary.focus(); }
  };
  settings.addEventListener('focusout', event => {
    if (!settings.contains(event.relatedTarget as Node | null)) settings.open = false;
  });
  stop.className = 'blok-speech-stop';
  controls.append(tabs, meter, toggle, stop, settings);
  element.append(dateLabel, controls, status, stream);
  let startedAt = new Date();
  let initialized = false;
  let keepAudio = false;
  let key: string | undefined;
  let draft = '';
  let paused = false;
  let nativePause = false;
  let pauseRequested = false;
  let stopping = false;
  let restartForLanguage = false;
  let settled: (() => void) | undefined;
  let finalization: Promise<void> | undefined;
  let visible = false;
  let timer: number | undefined;
  let generation = 0;
  let sequence: Promise<void> = Promise.resolve();
  const invoke = (id: string, operation: string) => nativeBridge()!.invoke('speech_session', {
    key: id, operation, language: language.value,
  }) as Promise<SpeechSnapshot>;
  for (const entry of readHistory()) addFile(entry);
  const resetMeter = () => bars.forEach(bar => { bar.style.height = '3px'; });
  const showStatus = (value: string) => { if (status.textContent !== value) status.textContent = value; };
  function appendSegment(text: string, at: number) {
    if (text.trim()) {
      save(text.trim(), at);
      const row = document.createElement('li');
      const time = document.createElement('time');
      const date = new Date(at);
      time.dateTime = date.toISOString();
      time.textContent = date.toLocaleTimeString(shellLocale(), {hour: '2-digit', minute: '2-digit'});
      row.append(time, document.createTextNode(text));
      segments.append(row);
    }
  }
  function commit() {
    appendSegment(draft, segmentAt);
    draft = '';
    preview.textContent = '';
  }
  const setVisible = (value: boolean) => { visible = value; element.hidden = !value; changed(); };

  function finish(message?: string) {
    clearTimeout(timer);
    key = undefined;
    commit();
    paused = pauseRequested;
    pauseRequested = false;
    element.removeAttribute('data-running');
    status.classList.remove('shimmer');
    resetMeter();
    meter.hidden = true;
    language.disabled = false;
    toggle.hidden = !paused && !message;
    toggle.disabled = false;
    iconButton(toggle, message ? shellText('Réessayer') : shellText('Reprendre'), message ? RotateCcw : Play);
    iconButton(stop, message ? shellText('Fermer') : shellText('Terminer'), message ? X : Square);
    stop.disabled = false;
    showStatus(message || (paused ? shellText('En pause') : ''));
    setVisible(!!message || paused);
    settled?.();
    settled = undefined;
    finalization = undefined;
  }

  function request(operation: 'start' | 'start-mp3' | 'poll' | 'pause' | 'resume' | 'stop') {
    clearTimeout(timer);
    const id = key;
    if (!id) return;
    const current = ++generation;
    sequence = sequence.then(async () => {
      if (key !== id) return;
      const state = await invoke(id, operation);
      if (key !== id) return;
      if (state.segments) {
        nativePause = true;
        for (const segment of state.segments) appendSegment(segment.text, segment.at);
        // The native task may roll over while WebKit's timers are suspended.
        draft = state.text ?? '';
        if (state.segmentAt) segmentAt = state.segmentAt;
      } else if (state.text) draft = state.text;
      if (state.stoppedByUser) { stopping = true; restartForLanguage = pauseRequested = false; }
      if (state.audioSaved) fileSaved({key: id, at: startedAt.getTime()});
      if (current !== generation) return;
      if (preview.textContent !== draft) preview.textContent = draft;
      if (state.phase === 'done' || state.phase === 'error') {
        const continueListening = state.phase === 'done' && (restartForLanguage || (!stopping && !!draft));
        restartForLanguage = false;
        finish(state.phase === 'error' ? state.message || shellText('Transcription indisponible') : undefined);
        if (continueListening) startSegment();
        return;
      }
      const listening = state.phase === 'listening';
      paused = state.phase === 'paused';
      if (paused && restartForLanguage && keepAudio && !stopping) {
        restartForLanguage = false;
        request('resume');
        return;
      }
      const transitioning = state.phase === 'pausing' || state.phase === 'finishing';
      language.disabled = (!listening && !paused) || stopping;
      element.toggleAttribute('data-running', !paused);
      status.classList.toggle('shimmer', !paused);
      iconButton(toggle, paused ? shellText('Reprendre') : shellText('Pause'), paused ? Play : Pause);
      toggle.disabled = transitioning || stopping;
      meter.hidden = !listening;
      toggle.hidden = !listening && !paused;
      stop.disabled = state.phase === 'finishing';
      showStatus(paused || state.phase === 'pausing' ? shellText('En pause') : listening ? shellText(keepAudio ? 'Transcription et enregistrement MP3 en cours' : 'Transcription en cours') :
        state.phase === 'finishing' ? shellText('Finalisation de la transcription…') : shellText('Accès au microphone…'));
      if (listening) {
        if (!initialized) {
          initialized = true;
          meetingStarted?.(startedAt);
        }
        for (let i = 0; i < bars.length - 1; i++) bars[i].style.height = bars[i + 1].style.height;
        bars[bars.length - 1].style.height = (3 + Math.min(100, Math.max(0, state.level ?? 0)) * .13) + 'px';
      }
      timer = window.setTimeout(() => request('poll'), 150);
    }).catch(() => {
      if (id !== key) return;
      void invoke(id, 'cancel').catch(() => {});
      finish(shellText('Transcription interrompue'));
    });
  }

  function start(withAudio = false) {
    if (key) return;
    if (!visible) {
      keepAudio = withAudio;
      segments.replaceChildren();
      settings.open = false;
      showView(false);
      initialized = false;
      startedAt = new Date();
      dateValue.dateTime = startedAt.toISOString();
      dateValue.textContent = startedAt.toLocaleDateString(shellLocale(), {day: 'numeric', month: 'long', year: 'numeric'});
    }
    startSegment();
  }

  function startSegment() {
    if (key) return;
    segmentAt = Date.now();
    language.disabled = true;
    iconButton(stop, shellText('Terminer'), Square);
    resetMeter();
    key = crypto.randomUUID();
    nativePause = false;
    stopping = paused = pauseRequested = false;
    toggle.disabled = stop.disabled = false;
    toggle.hidden = true;
    iconButton(toggle, shellText('Pause'), Pause);
    meter.hidden = true;
    element.setAttribute('data-running', '');
    status.classList.add('shimmer');
    showStatus(shellText('Accès au microphone…'));
    setVisible(true);
    request(keepAudio ? 'start-mp3' : 'start');
  }

  function leave() {
    restartForLanguage = false;
    clearTimeout(timer);
    const id = key;
    key = undefined;
    generation++;
    if (id) void sequence.then(() => invoke(id, 'cancel')).catch(() => {});
    pauseRequested = false;
    if (visible) finish();
  }

  function stopSegment() {
    if (!key) return;
    if (!finalization) {
      finalization = new Promise<void>(resolve => { settled = resolve; });
      stopping = true;
      language.disabled = true;
      stop.disabled = toggle.disabled = true;
      request('stop');
    }
    return finalization;
  }

  function finalize() {
    restartForLanguage = false;
    return stopSegment();
  }

  toggle.onclick = () => {
    if (!key) start();
    else if (nativePause) { toggle.disabled = true; request(paused ? 'resume' : 'pause'); }
    else { pauseRequested = true; void finalize(); }
  };
  stop.onclick = () => {
    if (!key) { leave(); return; }
    pauseRequested = false;
    void finalize();
  };
  element.hidden = true;
  return { element, files, start, leave, finalize, get visible() { return visible; } };
}
