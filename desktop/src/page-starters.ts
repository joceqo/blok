import type { Blok } from '@bloklabs/core/full';
import { Database, Toggle } from '@bloklabs/core/tools';
import { PopoverDesktop } from '@blok/popover';
import { PopoverItemType } from '../../types/utils/popover/popover-item-type';
import { createElement, CalendarDays, ChartGantt, Columns3, Download, Ellipsis, FileAudio, GalleryHorizontalEnd, LayoutTemplate, List, NotepadText, Table2 } from 'lucide';
import mascot from '../../docs/public/logo-no-sign.png';
import { canTranscribe, createPageTranscription } from './page-transcription';
import { shellLocale, shellText } from './shell-i18n';
import './page-starters.css';

function meetingControls(blockId: string, start: (blockId: string, withAudio: boolean) => void): HTMLElement {
  const controls = document.createElement('div');
  controls.className = 'blok-meeting-controls';
  for (const withAudio of [false, true]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = shellText(withAudio ? 'Transcrire et conserver le MP3' : 'Commencer la transcription');
    button.onclick = () => start(blockId, withAudio);
    controls.append(button);
  }
  return controls;
}

export function meetingNotesTool(start: (blockId: string, withAudio: boolean) => void) {
  const title = shellText('Enregistrement');
  return {
    class: Toggle,
    toolbox: [Toggle.toolbox ?? []].flat().concat({
      name: 'meeting-notes', title, section: 'media',
      icon: createElement(FileAudio, {width: 20, height: 20}).outerHTML,
      data: {meetingNotes: true},
      searchTerms: ['record', 'recording', 'meeting', 'transcription', 'enregistrer', 'enregistrement', 'réunion'],
    }),
    config: {meetingNotes: {title, renderControls: (id: string) => meetingControls(id, start)}},
  };
}

export function mountPageStarters(canvas: HTMLElement, holder: HTMLElement, editor: Blok,
  canEdit: () => boolean, hasWritingAssistant: boolean, openImport?: () => void, audioPageKey?: string) {
  const root = document.createElement('div');
  root.className = 'blok-page-starters';
  root.hidden = true;
  const actions = document.createElement('div');
  actions.className = 'blok-page-starter-buttons';
  actions.setAttribute('role', 'group');
  const label = document.createElement('div');
  label.className = 'blok-page-starters-label';
  label.textContent = shellText('Premiers pas') + '…';
  actions.setAttribute('aria-label', shellText('Premiers pas'));
  let menu: PopoverDesktop | undefined;
  let gallery: {close(): void} | undefined;
  const empty = () => editor.blocks.getBlocksCount() === 0 || (editor.blocks.getBlocksCount() === 1 &&
    editor.blocks.getBlockByIndex(0)?.name === 'paragraph' && editor.blocks.getBlockByIndex(0)?.isEmpty === true);
  const writable = () => canEdit() && !editor.readOnly.isEnabled;
  let transcriptBlock: string | undefined;
  let inline = false;
  const recording = createPageTranscription((text, at) => {
    if (!writable()) return;
    // Paragraph input is rich HTML. Treat every recognized word as literal text.
    const plain = document.createElement('span');
    const clock = new Date(at).toLocaleTimeString(shellLocale(), {hour: '2-digit', minute: '2-digit'});
    plain.textContent = clock + ' · ' + text;
    const append = () => {
      if (transcriptBlock && !editor.blocks.getById(transcriptBlock)) return;
      if (!transcriptBlock) {
        transcriptBlock = editor.blocks.insertAt('toggle', {text: shellText('Transcription'), meetingNotes: true}, {position: 'end'}).id;
      }
      editor.blocks.insertAt('paragraph', {text: plain.innerHTML}, {parentId: transcriptBlock, position: 'end'});
    };
    if (editor.blocks.transact) editor.blocks.transact(append);
    else append();
  }, refresh, date => {
    if (!writable()) return;
    const title = editor.title.get().trim();
    if (title && title !== shellText('Nouvelle page')) return;
    editor.title.set(shellText('Réunion du {date}', {date: date.toLocaleDateString(shellLocale(), {day: 'numeric', month: 'long'})}));
    if (!editor.title.icon.get()) editor.title.icon.set({type: 'emoji', value: '📅'});
  }, audioPageKey);

  function refresh() {
    holder.toggleAttribute('data-blok-recording', recording.visible);
    if (inline) {
      const controls = transcriptBlock && editor.blocks.getById(transcriptBlock)?.holder.querySelector('.blok-meeting-controls');
      if (recording.visible && controls && recording.element.parentElement !== controls) {
        controls.append(recording.element);
        recording.element.style.marginInlineStart = '';
        recording.element.style.width = '';
      } else if (!recording.visible) {
        inline = false;
        recording.files.after(recording.element);
        align();
      }
    }
    actions.hidden = label.hidden = recording.visible;
    if (menu?.isShown && (!writable() || !empty())) menu.hide();
    setVisible(recording.visible || (writable() && empty()));
  }

  function setVisible(visible: boolean) {
    if (root.hidden === !visible) return;
    root.hidden = !visible;
    canvas.toggleAttribute('data-desktop-page-starters', visible);
    // The writing assistant is portaled to body, outside the page canvas.
    document.body.toggleAttribute('data-desktop-page-starters',
      visible || document.querySelector('.blok-page-starters:not([hidden])') !== null);
  }

  const ready = () => root.isConnected && writable() && empty() && !recording.visible;
  const glyph = (icon: typeof Table2) => createElement(icon, { width: '16', height: '16', 'aria-hidden': 'true' });
  function button(name: string, icon: Element, action: () => void, iconOnly = false) {
    const control = document.createElement('button');
    control.type = 'button';
    control.append(icon);
    if (iconOnly) control.setAttribute('aria-label', name);
    else control.append(name);
    control.onclick = () => { if (ready()) action(); };
    actions.append(control);
    return control;
  }

  function database(initialView?: string) {
    if (!ready()) return;
    const first = editor.blocks.getBlockByIndex(0);
    const block = editor.blocks.insert('database', initialView ? { initialView } : {}, undefined, 0, true, !!first, undefined, undefined, 'user');
    refresh();
    return block;
  }

  if (canTranscribe()) {
    const dot = document.createElement('span');
    dot.className = 'blok-page-record-dot';
    dot.setAttribute('aria-hidden', 'true');
    button(shellText('Commencer la transcription'), dot, () => { transcriptBlock = undefined; recording.start(); });
  }
  if (hasWritingAssistant) {
    const avatar = document.createElement('img');
    avatar.src = mascot;
    avatar.alt = '';
    avatar.width = avatar.height = 18;
    button(shellText('Demander à l’IA'), avatar, () => {
      editor.caret.setToBlock(0, 'start');
      editor.agent.openAssistant({ inPlace: true });
    });
  }
  button(shellText('Base de données'), glyph(Table2), () => database('table'));
  button(shellText('Formulaire'), glyph(NotepadText), () => database('form'));

  function templates() {
    gallery = Database.showTemplateGallery({
      t: (key, vars) => editor.i18n.t(key, vars),
      directionSource: holder,
      onEmpty: () => database('table'),
      onTemplate: id => database()?.call('pickStarter', { id }),
    });
  }
  const views = [
    ['table', 'Table', Table2], ['board', 'Tableau kanban', Columns3], ['list', 'Liste', List],
    ['timeline', 'Chronologie', ChartGantt], ['calendar', 'Calendrier', CalendarDays], ['gallery', 'Galerie', GalleryHorizontalEnd],
  ] as const;
  const more = button(shellText('Autres actions'), glyph(Ellipsis), () => {
    if (menu?.isShown) { menu.hide(); return; }
    let selected: (() => void) | undefined;
    const item = (name: string, title: string, icon: typeof Table2, run: () => void) => ({
      name, title: shellText(title), icon: glyph(icon).outerHTML, closeOnActivate: true,
      onActivate: () => { selected = run; },
    });
    const popover = new PopoverDesktop({
      trigger: more, width: '204px', autoFocusFirstItem: true,
      items: [
        ...(canTranscribe() ? [item('record-mp3', 'Transcrire et conserver le MP3', FileAudio, () => {
          transcriptBlock = undefined;
          recording.start(true);
        })] : []),
        item('templates', 'Modèles', LayoutTemplate, templates),
        ...views.map(([view, title, icon]) => item(view, title, icon, () => database(view))),
        ...(openImport ? [{ type: PopoverItemType.Separator } as const, item('import', 'Importer', Download, openImport)] : []),
      ],
    });
    menu = popover;
    more.setAttribute('aria-expanded', 'true');
    popover.on('closed', () => {
      more.setAttribute('aria-expanded', 'false');
      queueMicrotask(() => {
        if (popover !== menu) return;
        menu = undefined;
        popover.destroy();
        if (selected && ready()) selected();
      });
    });
    popover.show();
  }, true);
  more.className = 'blok-page-starters-more';
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  root.append(label, actions);
  let redactor = holder.querySelector<HTMLElement>('[data-blok-redactor]');
  /**
   * Keep the past recordings and the live transcription ABOVE the page's
   * content. The editor often has not mounted its redactor yet when a page
   * opens, and appending to the canvas then leaves them below every block —
   * off the bottom of a long page, which is how saved recordings became
   * unreachable from the UI.
   */
  const place = (): void => {
    const mounted = holder.querySelector<HTMLElement>('[data-blok-redactor]');

    if (mounted === null || inline) return;
    redactor = mounted;
    if (recording.element.nextElementSibling === mounted && recording.files.nextElementSibling === recording.element) return;
    mounted.before(recording.files, recording.element);
    align();
  };

  if (redactor) redactor.before(recording.files, recording.element);
  else canvas.append(recording.files, recording.element);
  canvas.append(root);
  // Match the live title column, including the editor gutter, wide mode and RTL.
  const title = holder.querySelector<HTMLElement>('[data-blok-page-title]');
  const align = () => {
    if (!title) return;
    const bounds = canvas.getBoundingClientRect();
    const edge = title.getBoundingClientRect();
    const rtl = getComputedStyle(canvas).direction === 'rtl';
    const parent = recording.element.parentElement?.getBoundingClientRect();
    if (parent && redactor && !inline) {
      recording.element.style.marginInlineStart = Math.max(0, rtl ? parent.right - edge.right : edge.left - parent.left) + 'px';
      recording.element.style.width = edge.width + 'px';
      recording.files.style.marginInlineStart = recording.element.style.marginInlineStart;
      recording.files.style.width = recording.element.style.width;
    }
    root.style.setProperty('--starter-inset', Math.max(12, rtl ? bounds.right - edge.right : edge.left - bounds.left) + 'px');
  };
  let frame = 0;
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(align);
  });
  resize.observe(canvas);
  if (title) resize.observe(title);
  refresh();
  align();
  const observer = new MutationObserver(() => {
    if (recording.visible && (!writable() || (transcriptBlock && !editor.blocks.getById(transcriptBlock)))) recording.leave();
    place();
    refresh();
  });
  observer.observe(holder, {subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['contenteditable']});
  window.addEventListener('pagehide', recording.leave);
  return {
    startInBlock(blockId: string, withAudio: boolean) {
      if (!root.isConnected || !writable() || recording.visible || !editor.blocks.getById(blockId)) return;
      inline = true;
      transcriptBlock = blockId;
      recording.start(withAudio);
    },
    finalize: recording.finalize,
    destroy() {
      observer.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      const activeMenu = menu;
      menu = undefined;
      activeMenu?.destroy();
      gallery?.close();
      window.removeEventListener('pagehide', recording.leave);
      recording.leave();
      recording.element.remove();
      recording.files.remove();
      setVisible(false);
      root.remove();
    },
  };
}
