import { matchesMime } from '../../components/utils/mime-match';
import { syncPortalDirection } from '../../components/utils/portal-direction';
import type { I18nInstance } from '../../components/utils/tools';
import { tr } from './i18n';
import { COVER_TYPES, COVER_MAX_SIZE } from './constants';
import { promoteToTopLayer, removeFromTopLayer } from '../../components/utils/top-layer';
import { safeImageSrc } from '../../shared/sanitize-url';
import { getTabbables } from '../../components/utils/modal-dialog';
import { isSheetLoaded, loadSheet } from '../../components/utils/lazy-styles';
import { registerLayer } from '../../components/utils/dismissable-layer';
import {
  positionAnchored,
  createPositionTracker,
} from '../../components/utils/popover/anchored-position';
import {
  renderMediaEmptyState,
  type MediaEmptyStateElement,
} from '../../components/utils/media-empty-state';

/** Validate a chosen cover file. Returns an error message, or null when valid. */
export function validateCoverFile(file: File, i18n?: I18nInstance): string | null {
  if (file.type && !matchesMime(file.type, [...COVER_TYPES])) {
    return tr(i18n, 'tools.audio.coverErrorType', 'Choose an image file');
  }
  if (file.size > COVER_MAX_SIZE) {
    return tr(i18n, 'tools.audio.coverErrorTooLarge', 'Image is too large');
  }
  return null;
}

export interface CoverGalleryGroup {
  label: string;
  items: ReadonlyArray<{label: string; url: string}>;
}

export interface OpenCoverPickerOptions {
  /** Optional host-owned gallery, alongside the existing upload and link paths. */
  gallery?: ReadonlyArray<CoverGalleryGroup>;
  /** Element the picker is visually anchored to (the cover art). */
  anchor: HTMLElement;
  /**
   * The button that opened the picker. It carries the aria-haspopup /
   * aria-expanded state (a role-less anchor div is mute to AT) and regains
   * focus when the picker closes. Falls back to `anchor` when omitted.
   */
  trigger?: HTMLElement;
  onFile(file: File): void;
  onUrl(url: string): void;
  onClose?(): void;
  i18n?: I18nInstance;
}

export interface CoverPickerHandle {
  close(): void;
  setError(message: string | null): void;
}

export function openCoverPicker(opts: OpenCoverPickerOptions): CoverPickerHandle {
  const dialog = document.createElement('div');
  dialog.className = 'blok-audio-cover-picker';
  dialog.setAttribute('data-role', 'audio-cover-picker');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', tr(opts.i18n, 'tools.audio.coverSet', 'Set cover image'));

  const surface: MediaEmptyStateElement = renderMediaEmptyState({
    acceptTypes: [...COVER_TYPES],
    onFile: opts.onFile,
    onUrl: opts.onUrl,
    // The picker is a floating popover, so the inline height tween only reads as
    // lag here. Slide the incoming panel in from the travel direction instead —
    // the swap keeps its personality while the popover resizes instantly.
    swap: 'slide',
    labels: {
      add: tr(opts.i18n, 'tools.audio.coverAdd', 'Add a cover'),
      upload: tr(opts.i18n, 'tools.audio.coverUpload', 'Upload'),
      embed: tr(opts.i18n, 'tools.audio.coverLink', 'Link'),
      chooseFile: tr(opts.i18n, 'tools.audio.coverChooseFile', 'Choose file'),
      orDropHere: tr(opts.i18n, 'tools.audio.coverOrDropHere', 'or drop an image here'),
      dropToUpload: tr(opts.i18n, 'tools.audio.coverDropToUpload', 'Drop to upload'),
      urlPlaceholder: tr(opts.i18n, 'tools.audio.coverUrlPlaceholder', 'Paste an image URL…'),
      urlAria: tr(opts.i18n, 'tools.audio.coverUrlAria', 'Image URL'),
      submit: tr(opts.i18n, 'tools.audio.coverInsert', 'Insert'),
      sourceAria: tr(opts.i18n, 'tools.audio.coverSourceAria', 'Cover source'),
    },
  });
  dialog.appendChild(surface);
  if (opts.gallery?.length) {
    const tabs = surface.querySelector<HTMLElement>('[role="tablist"]')!;
    const panel = surface.querySelector<HTMLElement>('[role="tabpanel"]')!;
    const gallery = document.createElement('div');
    gallery.className = 'blok-cover-gallery';
    gallery.setAttribute('role', 'tabpanel');
    const galleryTab = document.createElement('button');
    galleryTab.type = 'button';
    galleryTab.className = 'blok-media-empty__tab';
    galleryTab.setAttribute('role', 'tab');
    galleryTab.setAttribute('data-tab', 'gallery');
    galleryTab.textContent = tr(opts.i18n, 'tools.audio.coverGallery', 'Gallery');
    galleryTab.id = `${panel.id}-gallery-tab`;
    gallery.id = `${panel.id}-gallery`;
    galleryTab.setAttribute('aria-controls', gallery.id);
    gallery.setAttribute('aria-labelledby', galleryTab.id);
    const existingTabs = [...tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const allTabs = [galleryTab, ...existingTabs];
    const select = (selected: HTMLButtonElement): void => {
      const showing = selected === galleryTab;
      gallery.hidden = !showing;
      panel.hidden = showing;
      for (const tab of allTabs) {
        tab.setAttribute('aria-selected', String(tab === selected));
        tab.tabIndex = tab === selected ? 0 : -1;
        if (tab === selected) tab.setAttribute('aria-current', 'true');
        else tab.removeAttribute('aria-current');
      }
      surface.setError(null);
    };
    galleryTab.addEventListener('click', () => select(galleryTab));
    for (const tab of existingTabs) tab.addEventListener('click', () => select(tab));
    tabs.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const current = allTabs.indexOf(event.target as HTMLButtonElement);
      if (current < 0) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? allTabs.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : allTabs.length - 1)) % allTabs.length;
      allTabs[next].click(); allTabs[next].focus();
    }, true);
    for (const group of opts.gallery) {
      const section = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = group.label;
      const grid = document.createElement('div');
      grid.className = 'blok-cover-gallery__grid';
      for (const item of group.items) {
        const url = safeImageSrc(item.url);
        if (url === null) continue;
        const option = document.createElement('button');
        option.type = 'button';
        option.setAttribute('aria-label', item.label);
        option.title = item.label;
        const image = document.createElement('img');
        image.src = url; image.alt = ''; image.loading = 'lazy';
        option.append(image);
        option.addEventListener('click', () => opts.onUrl(item.url));
        grid.append(option);
      }
      section.append(heading, grid); gallery.append(section);
    }
    tabs.prepend(galleryTab);
    panel.after(gallery);
    select(galleryTab);
  }

  // The element that owns the picker's ARIA state and regains focus on close.
  const trigger = opts.trigger ?? opts.anchor;

  // Fallback focus target for when the trigger's block was torn down
  // mid-session (an isConnected guard covers that on close).
  const previouslyFocused = document.activeElement;

  const state = { detached: false };
  // Anchored positioning via the shared engine: prefers the space below the
  // anchor, flips above when the viewport bottom would clip the picker, and
  // clamps horizontally. Coordinates are document-relative → absolute.
  const reposition = (): void => {
    if (!state.detached) {
      positionAnchored(dialog, opts.anchor, { side: 'bottom', offset: 8 });
    }
  };

  // A database row opens it too, before the media sheet may be in. Unstyled it
  // would flash at full size, so it stays invisible and unfocused until then.
  const styled = isSheetLoaded('media');

  if (!styled) {
    dialog.style.visibility = 'hidden';
  }

  document.body.appendChild(dialog);
  // The anchor mirrors with the editor, so a flip re-places the picker.
  syncPortalDirection(dialog, { source: opts.anchor, onResync: reposition });
  promoteToTopLayer(dialog);
  dialog.style.position = 'absolute';
  reposition();

  // The picker is an anchored, non-modal dialog, so it advertises its open state
  // on the trigger button (mirrors the alt-text popover) rather than inert-ing
  // the page.
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'true');

  // Pull focus into the picker so keyboard + screen-reader users land inside it.
  const enter = (): void => getTabbables(dialog)[0]?.focus();

  if (styled) {
    enter();
  } else {
    void loadSheet('media').then(() => {
      if (state.detached) {
        return;
      }
      dialog.style.removeProperty('visibility');
      reposition();
      enter();
    });
  }

  // Keep the picker glued to the anchor across scroll / resize / own-size
  // changes (shared autoUpdate-style tracker).
  const tracker = createPositionTracker(dialog, reposition);
  tracker.attach();

  const detach = (): void => {
    if (state.detached) return;
    state.detached = true;
    document.removeEventListener('keydown', onKeyDown, true);
    tracker.detach();
    unregisterLayer();
    removeFromTopLayer(dialog);
    dialog.remove();
    trigger.setAttribute('aria-expanded', 'false');
    if (trigger.isConnected) {
      trigger.focus();
    } else if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
      previouslyFocused.focus();
    }
  };

  const close = (): void => {
    detach();
    opts.onClose?.();
  };

  // Escape + outside-press dismissal via the shared dismissable-layer stack
  // (one capture-phase listener pair for all floating surfaces; only the
  // topmost layer is peeled per interaction).
  const unregisterLayer = registerLayer({
    element: dialog,
    anchor: opts.anchor,
    onDismiss: () => close(),
  });

  // Soft focus trap: keep Tab / Shift+Tab cycling within the picker's own
  // tabbables (it is non-modal, so nothing inert-s the background).
  const trapTab = (event: KeyboardEvent): void => {
    const focusables = getTabbables(dialog);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  // Capture phase so the trap wins over the editor's own key handling.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') {
      trapTab(event);
    }
  };

  document.addEventListener('keydown', onKeyDown, true);

  return {
    close,
    setError: (message) => surface.setError(message),
  };
}
