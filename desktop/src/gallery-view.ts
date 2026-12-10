import { IconFile20, IconImage20, IconLink20, IconVideo20 } from '../../src/components/icons';
import { createEmptyState, wrapSearchField } from './components/dom';
import { filterAssets, previewOf, type GalleryAsset, type GalleryFilter, type GalleryType } from './gallery-data';
import { shellText } from './shell-i18n';
import './gallery.css';

export interface GalleryOptions {
  /** Les assets de l'espace, lus une fois à l'ouverture. */
  load(signal: AbortSignal): Promise<GalleryAsset[]>;
  /** Ouvre la page qui porte l'asset, sur son bloc. */
  open(pageId: string, blockId: string): void;
  /**
   * L'adresse lisible d'un fichier de l'espace. Un fichier privé (`/files/…`)
   * demande une adresse signée : sans elle, le serveur répond 401.
   */
  resolve?(url: string): Promise<string>;
  /**
   * La carte d'un lien qui n'a pas encore d'image : titre, image, site. Demandée
   * quand sa tuile paraît, une fois par lien ; le serveur la garde pour tous.
   */
  preview?(link: { url: string; pageId: string }): Promise<{ title?: string; image?: string; favicon?: string; domain?: string }>;
}

const FILTERS: readonly { value: GalleryFilter; label: string }[] = [
  { value: 'all', label: 'Tout' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Vidéos' },
  { value: 'bookmark', label: 'Liens' },
  { value: 'file', label: 'Fichiers' },
];

const TYPE_ICONS = {
  image: IconImage20,
  video: IconVideo20,
  bookmark: IconLink20,
  link: IconLink20,
  file: IconFile20,
} satisfies Record<GalleryType, string>;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, attribute: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.setAttribute(attribute, '');
  if (text !== undefined) node.textContent = text;
  return node;
}

const TYPE_NAMES = {
  image: 'Image',
  video: 'Vidéo',
  bookmark: 'Lien',
  link: 'Lien',
  file: 'Fichier',
} satisfies Record<GalleryType, string>;

/**
 * Ce que la tuile dit d'elle-même, quand elle a quelque chose à dire : une
 * légende, un titre, un site, un nom de fichier. Jamais la fin d'une URL — une
 * image sans légende afficherait « 500 ».
 */
function nameOf(asset: GalleryAsset): string | undefined {
  const last = decodeURIComponent(new URL(asset.url, 'https://blok.invalid').pathname.split('/').pop() ?? '');
  const fileName = asset.type === 'file' || asset.type === 'video' ? (/\.[a-z0-9]{1,8}$/i.test(last) ? last : undefined) : undefined;
  return asset.caption ?? asset.title ?? asset.domain ?? fileName;
}

function tile(asset: GalleryAsset, options: GalleryOptions, whenShown: (tile: HTMLElement, run: () => Promise<void>) => void): HTMLButtonElement {
  const { open } = options;
  const button = element('button', 'data-desktop-gallery-tile');
  button.type = 'button';
  button.dataset.type = asset.type;
  const name = nameOf(asset);
  button.setAttribute('aria-label', `${name ?? shellText(TYPE_NAMES[asset.type])}, ${shellText('dans')} ${asset.pageTitle || shellText('Sans titre')}`);
  button.addEventListener('click', () => open(asset.pageId, asset.blockId));

  const preview = previewOf(asset);
  const media = element('span', 'data-desktop-gallery-media');
  const showIcon = (): void => {
    media.setAttribute('data-empty', '');
    media.innerHTML = TYPE_ICONS[asset.type];
  };
  // Une adresse signée vit une minute ; une image paresseuse peut se charger
  // bien après. Un premier échec redemande donc une adresse, un second laisse
  // la carte, pas un média cassé.
  const show = (target: HTMLImageElement | HTMLVideoElement, url: string, suffix = ''): void => {
    const sign = (): Promise<void> => (options.resolve ? options.resolve(url) : Promise.resolve(url))
      .then((src) => { target.src = src + suffix; });
    let retried = options.resolve === undefined;
    target.addEventListener('error', () => {
      if (retried) { target.remove(); showIcon(); return; }
      retried = true;
      sign().catch(showIcon);
    });
    sign().catch(showIcon);
  };
  if (asset.type === 'video') {
    const video = document.createElement('video');
    // Ses métadonnées seules : la première image, sans télécharger le film.
    video.preload = 'metadata';
    video.muted = true;
    // Avec ses seules métadonnées, WebKit ne peint aucune image : demander
    // l'instant 0,1 s lui fait décoder la première.
    show(video, asset.url, '#t=0.1');
    media.append(video);
  } else if (preview !== undefined) {
    const image = document.createElement('img');
    image.loading = 'lazy';
    image.decoding = 'async';
    image.alt = '';
    show(image, preview);
    media.append(image);
  } else {
    showIcon();
    const { preview: card } = options;
    if ((asset.type === 'bookmark' || asset.type === 'link') && card !== undefined) {
      whenShown(button, () => card({ url: asset.url, pageId: asset.pageId }).then((found) => {
          if (found.image === undefined) return;
          const image = document.createElement('img');
          image.decoding = 'async';
          image.alt = '';
          media.removeAttribute('data-empty');
          media.replaceChildren(image);
          show(image, found.image);
        }, () => undefined));
    }
  }

  const caption = element('span', 'data-desktop-gallery-caption');
  const page = element('span', 'data-desktop-gallery-page', asset.pageTitle || shellText('Sans titre'));
  if (name === undefined) {
    caption.append(page);
    button.append(media, caption);
    return button;
  }
  const title = element('span', 'data-desktop-gallery-name', name);
  if ((asset.type === 'bookmark' || asset.type === 'link') && asset.favicon) {
    const favicon = document.createElement('img');
    favicon.setAttribute('data-desktop-gallery-favicon', '');
    favicon.alt = '';
    favicon.src = asset.favicon;
    favicon.addEventListener('error', () => favicon.remove());
    title.prepend(favicon);
  }
  caption.append(title, page);
  button.append(media, caption);
  return button;
}

/**
 * La galerie d'un espace : chaque image, vidéo, fichier et lien de ses pages, en
 * mosaïque. Elle ne range rien elle-même. Chaque tuile ramène à la page, et au
 * bloc, d'où l'asset vient.
 */
export function mountGallery(host: HTMLElement, options: GalleryOptions): { destroy(): void } {
  const controller = new AbortController();
  // Au plus quatre cartes demandées à la fois : une page de liens en ferait des centaines.
  const waiting: (() => Promise<void>)[] = [];
  let running = 0;
  const pump = (): void => {
    while (running < 4 && waiting.length > 0 && !controller.signal.aborted) {
      const next = waiting.shift();
      if (next === undefined) return;
      running++;
      void next().finally(() => { running--; pump(); });
    }
  };
  const observed = new Map<Element, () => void>();
  const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const run = observed.get(entry.target);
      if (!entry.isIntersecting || run === undefined) continue;
      observed.delete(entry.target);
      observer?.unobserve(entry.target);
      run();
    }
  }, { rootMargin: '400px' });
  /** Lance `run` quand la tuile approche de l'écran, dans la file. */
  const whenShown = (element: HTMLElement, run: () => Promise<void>): void => {
    const queued = (): void => {
      waiting.push(run);
      pump();
    };
    if (observer === undefined) { queued(); return; }
    observed.set(element, queued);
    observer.observe(element);
  };
  const state = { assets: [] as GalleryAsset[], filter: 'all' as GalleryFilter, query: '' };

  const root = element('div', 'data-desktop-gallery');
  const header = element('header', 'data-desktop-gallery-header');
  const heading = element('h1', 'data-desktop-gallery-title', shellText('Assets'));
  const count = element('span', 'data-desktop-gallery-count');
  heading.append(count);

  const filters = element('div', 'data-desktop-gallery-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', shellText('Type d’asset'));
  const filterButtons = FILTERS.map(({ value, label }) => {
    const button = element('button', 'data-desktop-gallery-filter', shellText(label));
    button.type = 'button';
    button.setAttribute('data-desktop-gallery-filter', value);
    button.addEventListener('click', () => { state.filter = value; render(); });
    return button;
  });
  filters.append(...filterButtons);

  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = shellText('Rechercher une page, un titre, un site…');
  search.setAttribute('aria-label', shellText('Rechercher dans les assets'));
  search.addEventListener('input', () => { state.query = search.value; render(); });

  header.append(heading, filters, wrapSearchField(search));
  const body = element('div', 'data-desktop-gallery-body');
  root.append(header, body);
  host.replaceChildren(root);
  body.append(element('p', 'data-desktop-gallery-status', shellText('Chargement des assets…')));

  function render(): void {
    for (const button of filterButtons) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-desktop-gallery-filter') === state.filter));
    }
    const shown = filterAssets(state.assets, state.filter, state.query);
    count.textContent = String(shown.length);
    if (state.assets.length === 0) {
      body.replaceChildren(createEmptyState({
        title: shellText('Aucun asset pour l’instant'),
        description: shellText('Les images, vidéos, fichiers et liens de vos pages apparaîtront ici.'),
      }));
      return;
    }
    if (shown.length === 0) {
      body.replaceChildren(createEmptyState({ title: shellText('Aucun asset ne correspond') }));
      return;
    }
    const grid = element('div', 'data-desktop-gallery-grid');
    grid.append(...shown.map((asset) => tile(asset, options, whenShown)));
    body.replaceChildren(grid);
  }

  options.load(controller.signal).then(
    (assets) => {
      if (controller.signal.aborted) return;
      state.assets = assets;
      render();
    },
    () => {
      if (controller.signal.aborted) return;
      body.replaceChildren(createEmptyState({
        title: shellText('Impossible de charger les assets'),
        description: shellText('Le serveur de l’espace n’a pas répondu. Réessayez dans un instant.'),
      }));
    },
  );

  return {
    destroy() {
      controller.abort();
      observer?.disconnect();
      host.replaceChildren();
    },
  };
}
