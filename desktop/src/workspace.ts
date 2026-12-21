import { collaborationTransportReporter, startPageOpen, observePageOpen, reportPageOpenError, reportRowPageShown } from './browser-observability';
import { createRowPages } from './row-pages';
import { pageImageReader } from './page-images';
import { canTranscribe } from './page-transcription';
import { meetingNotesTool, mountPageStarters } from './page-starters';
import {describeDatabases,queryDatabase} from '../../apps/service-node/src/shell/database-reader';
import {databaseReadMemory,saveFeedback} from './chat-feedback';
import {shellText} from './shell-i18n';
import {rememberShellLanguage, shellLocale} from './shell-i18n';
import { libraryPageId, libraryPageUrl, librarySkillId, librarySkillUrl, libraryUrl, libraryView, type LibraryView } from './library-route';
import { calendarUrl, editorUrl, isCalendarUrl, routeFor } from './calendar-route';
import { galleryUrl, isGalleryUrl } from './gallery-route';
import { whiteboardElementTool } from './whiteboard-element';
import { mountPageWhiteboard, whiteboardPlacementTune } from './page-whiteboard';
import { clearPageRoute, pageIdForWorkspaceLink, pageUrlForView, pageView, resolveWorkspacePageLink, webPageLink, workspacePageLink, type PageView } from './page-link';
import { isOwnBlockChange, navigationEdits, navigationFavorites, navigationRecents } from './navigation-preferences';
import { moveDestinations, PageMoveConflict } from './page-move';
import { openPageHistory } from './page-history';
import { openMovePicker, openPageSearch } from './navigation-dialogs';
import { PopoverDesktop } from '@blok/popover';
import { customEmojiStore } from './custom-emojis';
import { createEmptyWorkspaceState } from './workspace-empty';
import { mountRemoteAssets } from './remote-assets';
import { mountSealedFiles } from './sealed-file-fetch';
import { Blok, allTools, type OutputData, type CollaborationStatusChangedPayload } from '@bloklabs/core/full';
import { Audio, Bookmark, File, Video, Callout, Code, Column, ColumnList, Database, DatabaseComment, DatabaseRow, Divider, Image, Page, PageLink, Quiz, QuizQuestion, Quote, Table, TableOfContents, Toggle, type PageConfig } from '@bloklabs/core/tools';
import { createReactPageFrame } from './sidebar/sidebar-frame';
import { createPageFrame, type PageFrame, type ShellPage, type SidebarAction } from '@blok/sidebar';
import { type DesktopPage, type WorkspaceIndex } from './storage';
import { serveEditorSelection } from './editor-selection';
import { RepositoryHttpError, workspaceRepository } from './workspace-repository';
import { WorkspaceConflictError } from './workspace-merge';
import { documentSyncStatus } from './document-sync-status';
import { pageAccess } from './page-access';
import { CloudApiError } from './cloud/client';
import { openRemoteTrash } from './cloud/trash';
import type { TeamPageNavigation } from './cloud/teamspaces';
import { openPageSharing } from './cloud/page-sharing';
import { groupPagesBySection, sectionNames } from './page-section';
import { nextPageIcon } from './page-icon-sync';
import { applyFavicon, brandedTitle } from './tab-identity';
import { describeAccessLoss } from './access-friction';
import { activeWorkspace, selectWorkspace, workspaceKey, type WorkspaceRef } from './workspace-registry';
import { migrateWorkspaceAssets } from './workspace-assets-migration';
import { createVaultCommitter, type VaultCommitter } from './vault';
import { createAutoBackup, type AutoBackup } from './backup-auto';
import { savedBackupDestination } from './workspace-backup';
import { nativeBridge } from './native-runtime';
import { CloudClient } from './cloud/client';
import { mentionPeople } from './cloud/mention-people';
import { nativeSessionAdapter } from './native-session';
import { nativeDemandesApi, nativeProjectApi, nativeSecretsApi, nativeTerminalApi } from './project-api';
import { linkProject, mirrorProjectLinks, projectFor, projectLinks, resolveProjectLink, unlinkProject } from './project-links';
import { explicitPageView, initialView, rememberedView, rememberView } from './page-views';
import { addProject, autoLinkProjects, type ProjectHost } from './project-discovery';
import { readFile, writeFile } from './storage';
import { capabilitiesFor, reloadOnCapabilityChange } from './capabilities';
import type { CapabilityPreferences } from '../../src/shell/capabilities';
import { toolsFor } from '../../src/shell/capability-tools';
import { createDesktopFooter, readAppearance } from './settings';
import {
  buildWelcomeDocuments,
  seedWelcomeDocuments,
  hasWelcomeSeeded,
  markWelcomeSeeded,
  shouldSeedWelcome,
  welcomePageId,
} from './welcome-seed';
import { markdownImportAttempt } from './markdown-import-attempt';
import { COVER_GALLERY, readCoverFile, createAddCoverButton, createPageCover, isPageCover, trackPageHeaderHover, type PageCover } from './cover';
import { chatLinks, pendingChat } from './chat-link';
import { chatStore } from './chat-store';
import { mountAgentAssistant, type AgentAssistantHandle } from '@blok/agent-assistant';
import { createAiClient, chatApproval, selectionKey } from './ai-client';
import { pageEditorAssistant } from './editor-assistant';
import { bindAssistantButton, createAssistantButton, createWorkspaceAssistant } from './assistant';
import { PrivatePages } from './private-pages';
import type { PlainPage } from './private-page-crypto';
import { askPrivatePassword, concealPrivatePage, renderLockedPage } from './private-page-view';
import { privateAgentJournal, privateRequestHandler, servePrivateRequests } from './private-agent-requests';
import { agentSessionMinutes } from './private-agent-minutes';
import { mountPageBacklinks } from './page-backlinks';
import { LEGACY_PRIVATE_TITLE, publishLegacyTitles } from './private-page-titles';
import { createPageToolbar, type PageBreadcrumbChoice, type PageBreadcrumbItem, type PageToolbar } from './page-toolbar';
import { mountPageTags, workspaceTagNames } from './page-tags';
import { changePageTags, maxPageTags, readPageTags } from '../../apps/service-node/src/shell/page-tags';
import { bindTitleDateMention, titleDateLabel, type TitleDateMentionBinding } from './title-date-mention';
import { createFloatingToc, type FloatingToc } from './floating-toc';
import { createCitedBlockNavigator } from './cited-block';
import type { DateDisplayChange } from '@blok/date-editor';

// `defaultTools` is paragraph, header and list — block tools only. The inline
// tools live in `allTools`, and without them the selection toolbar holds
// nothing but the two entries core supplies by itself.

/**
 * Sort les images d'un espace local de son JSON.
 *
 * Relu a chaque ouverture, sans marqueur : un espace restaure depuis une
 * sauvegarde ou importe arrive plein de data URL, et un marqueur pose au
 * premier demarrage l'aurait condamne a ne jamais etre migre. Le balayage ne
 * lit que du texte et ne reecrit que les pages qui portent une image, et il
 * tourne hors du chemin d'ouverture.
 */
async function migrateLocalAssets(
  ref: WorkspaceRef,
  pageIds: string[],
  store: (dataUrl: string) => Promise<string>,
): Promise<void> {
  try {
    const report = await migrateWorkspaceAssets({
      pageIds: () => Promise.resolve(pageIds),
      read: (id) => readFile(id, ref),
      write: (id, data) => writeFile(id, data, ref),
      store,
    });
    if (report.moved > 0) console.info('[blok] images sorties du JSON', report);
  } catch { /* Une migration ratee ne doit pas empecher l'espace de s'ouvrir. */ }
}


/**
 * L'historique git de cet espace, si la capacite est la.
 *
 * Le depot est pose a l'ouverture, et seulement quand quelque chose existe a
 * versionner. Les ecritures sont regroupees : un commit par sauvegarde
 * donnerait une revision par phrase tapee.
 */
function createVaultFor(ref: WorkspaceRef, capabilities: CapabilityPreferences): VaultCommitter {
  const scope = ref.kind === 'local' && ref.id !== 'default' ? { workspace: ref.id } : {};
  const bridge = (): { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } | undefined =>
    (window as { __TAURI_INTERNALS__?: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } }).__TAURI_INTERNALS__;
  const on = () => ref.kind === 'local' && capabilities.getSnapshot()['git-vault'] && bridge() !== undefined;
  return createVaultCommitter({
    enabled: on,
    delay: 20_000,
    async commit(message) {
      const tauri = bridge();
      if (!tauri) return null;
      await tauri.invoke('vault_init', scope);
      return (await tauri.invoke('vault_commit', { message, ...scope })) as string | null;
    },
    // Envoyer n'a de sens qu'avec un depot distant pose : sans lui, le coffre
    // reste entier sur cette machine, ce qui est deja l'essentiel.
    async sync() {
      const tauri = bridge();
      if (!tauri) return;
      const remote = (await tauri.invoke('vault_remote', scope)) as string | null;
      if (!remote) return;
      await tauri.invoke('vault_sync', scope);
    },
  });
}

/**
 * La sauvegarde git d'un espace servi par la base embarquée, tenue à jour.
 *
 * Un tel espace n'a pas de fichiers : `createVaultFor` ne peut rien pour lui,
 * et sa seule route vers git est la sauvegarde — qui attendait un clic. Avec
 * une destination enregistrée et l'interrupteur allumé, elle part d'elle-même
 * une fois le calme retombé.
 *
 * Deux minutes, et non vingt secondes comme un coffre : une sauvegarde lit
 * toute la base et pousse un commit, là où un coffre écrit un fichier.
 */
function createAutoBackupFor(ref: WorkspaceRef, flush: () => Promise<void>): AutoBackup | null {
  if (ref.kind !== 'remote' || !ref.device || !('__TAURI_INTERNALS__' in window)) return null;
  const id = ref.id;
  return createAutoBackup({
    enabled: () => savedBackupDestination(id) !== null,
    delay: 120_000,
    retryDelay: 60_000,
    maxRetries: 3,
    // Dix minutes au plus dehors, meme sans jamais lever les mains du clavier.
    maxWait: 600_000,
    async save() {
      const destination = savedBackupDestination(id);
      if (!destination) return;
      // Ce qui est encore dans l'éditeur n'est pas dans la base, et c'est la
      // base que la sauvegarde lit.
      await flush();
      // Le jeton reste vide : il sort du trousseau côté natif, au dernier moment.
      const result = (await nativeBridge()!.invoke('embedded_workspace_backup', {
        options: {
          action: 'save', kind: 'git', workspace: id,
          url: destination.url, user: destination.user ?? '', token: '',
          bucket: '', region: '', prefix: '',
        },
      })) as { error?: string } | undefined;
      if (result?.error) throw new Error(result.error);
    },
  });
}

const desktopTools = {
  ...allTools,
  whiteboardPlacement: whiteboardPlacementTune,
  whiteboardElement: whiteboardElementTool,
  paragraph: { ...allTools.paragraph, tunes: ['whiteboardPlacement'] },
  column_list: { class: ColumnList },
  column: { class: Column },
  table: { class: Table },
  database: { class: Database },
  'database-row': { class: DatabaseRow },
  'database-comment': { class: DatabaseComment },
  // Writing about a codebase needs these: code carries Prism highlighting, line
  // numbers, language detection and mermaid; the rest are what an explanation is
  // built from — callouts for the "why", toggles for detail a reader can fold away.
  code: { class: Code },
  callout: { class: Callout },
  toggle: { class: Toggle },
  quote: { class: Quote },
  // A page that explains something can check what the reader kept from it.
  quiz: { class: Quiz },
  'quiz-question': { class: QuizQuestion },
  divider: { class: Divider },
  // A page about a UI needs to show it; an explanation long enough to scroll needs
  // its own map. Both ship in the core and were simply never named here.
  image: { class: Image },
  bookmark: { class: Bookmark },
  file: { class: File },
  audio: { class: Audio },
  video: { class: Video },
  table_of_contents: { class: TableOfContents },
};

export interface Workspace {
  element: HTMLElement;
  hasPage(id: string): boolean;
  start(): Promise<void>;
  flush(): Promise<void>;
  onRoute(): void;
  toggleSidebar(): void;
  createPage(parentId?: string | null): void;
}


function adoptRemoteFields(live: DesktopPage, remote: DesktopPage): void {
  const target = live as unknown as Record<string, unknown>;
  for (const key of Object.keys(target)) {
    if (!(key in remote)) Reflect.deleteProperty(target, key);
  }
  Object.assign(live, remote);
}

export function createWorkspace(onLayout: (width: number) => void, onPageIcon: (id: string, icon: string) => void, options: { ref?: WorkspaceRef } = {}): Workspace {
  const ref = Object.freeze({... (options.ref ?? activeWorkspace())});
  const repository = workspaceRepository(ref);
  // Les pages privées : chiffrées dans l'app, la clé derrière Touch ID.
  const privatePages = ref.kind === 'remote' ? new PrivatePages(workspaceKey(ref), {
    invoke: (command, args) => {
      const tauri = (window as { __TAURI_INTERNALS__?: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> } }).__TAURI_INTERNALS__;
      return tauri ? tauri.invoke(command, args) : Promise.reject(new Error(shellText('Les pages privées demandent l’app Blok pour Mac.')));
    },
    request: (method, path, body) => repository.privateRequest(method, path, body),
  }) : null;
  const favorites = navigationFavorites(ref);
  const recentPages = navigationRecents(ref);
  const edits = navigationEdits(ref);
  const localAuthor = () => (ref.id === 'default' && localStorage.getItem('blok:desktop:profile-name')) || shellText('Profil local');
  const localCreation = () => ref.kind === 'local' ? {localCreation: {at: Date.now(), name: localAuthor()}} : {};
  const markEdit = (id: string) => {
    edits.mark(id, ref.kind === 'local' ? localAuthor() : undefined);
    autoBackup?.touch();
  };
  const pageUrl = (id: string, view?: PageView): string => workspacePageLink(ref, id, view);
  const emojis = customEmojiStore(ref);
  const pageIcon = (value: string) => /^(https?:|data:image\/|\/files\/)/i.test(value) ? {type: 'image' as const, url: value} : {type: 'emoji' as const, value};
  if (ref.kind === 'remote' && '__TAURI_INTERNALS__' in window) mountRemoteAssets(ref.server, repository.assetUrl);
  // Monté après : les fichiers chiffrés passent d'abord par ici, puis par la résolution des fichiers distants.
  if (privatePages) mountSealedFiles((sealed) => privatePages.openFile(sealed));
  // L'interface ne savait dire qu'une chose : cet espace est-il en lecture seule ?
  // Elle dit désormais : cette page-ci l'est-elle. Le niveau vient de l'index, et
  // se réévalue à chaque fois qu'il est reçu.
  const ws: {
    access: ReturnType<typeof pageAccess>;
    index: WorkspaceIndex | null;
    editor: Blok | null;
    documentStatus?: CollaborationStatusChangedPayload;
    selection: number;
    frame: PageFrame & { setPagesError?(): void };
    pageActionObserver: MutationObserver | null;
    assistant: AgentAssistantHandle;
    readonly pageCanvas: HTMLElement;
    footer: HTMLElement;
    pageToolbar: PageToolbar | null;
    refreshPagePresentation: (() => void) | null;
    titleDateMention: TitleDateMentionBinding | null;
    floatingToc: FloatingToc | null;
    currentId: string;
    generation: number;
    dateTimer: number | null;
    saveOrder: Promise<void>;
    pendingManifests: number;
    manifestFailed: boolean;
    manifestError?: unknown;
    refreshingManifest: boolean;
    metadataAction: boolean;
    movingPage: boolean;
    closeSearch: (() => void) | undefined;
  } = {
    access: pageAccess(ref, undefined),
    index: null,
    editor: null,
    selection: 0,
    frame: null as unknown as PageFrame,
    pageActionObserver: null,
    assistant: null as unknown as AgentAssistantHandle,
    pageCanvas: document.createElement('div'),
    footer: null as unknown as HTMLElement,
    pageToolbar: null,
    refreshPagePresentation: null,
    titleDateMention: null,
    floatingToc: null,
    currentId: '',
    generation: 0,
    dateTimer: null,
    saveOrder: Promise.resolve(),
    pendingManifests: 0,
    manifestFailed: false,
    refreshingManifest: false,
    metadataAction: false,
    movingPage: false,
    closeSearch: undefined,
  };
  let calendar: { destroy(): void } | undefined;
  let gallery: { destroy(): void } | undefined;
  let board: ReturnType<typeof mountPageWhiteboard> | undefined;
  let openingCalendar: number | undefined;
  let library: ReturnType<typeof import('./workspace-library').mountWorkspaceLibrary> | undefined;
  let pageTags: ReturnType<typeof mountPageTags> | undefined;
  let pageBacklinks: ReturnType<typeof mountPageBacklinks> | undefined;
  let openingLibrary: string | undefined;
  let libraryPage: string | null | undefined;
  let libraryRequest = 0;
  let pageSheet: ReturnType<typeof import('./library-page-peek').mountLibraryPageSheet> | undefined;
  let peekReturnFocus: HTMLElement | undefined;
  let libraryHistory: {ids: string[]; visits: Map<string, number | undefined>} | undefined;
  const currentLibrary = () => libraryView(new URL(location.href));
  // Ce que cette installation sait faire. Le build pose le plafond — un DMG
  // construit sans une fonctionnalité ne peut pas la voir rouvrir par un
  // réglage — et le choix personnel se range sous lui, par espace.
  const capabilities = capabilitiesFor(ref);
  reloadOnCapabilityChange(ref);
  const vault = createVaultFor(ref, capabilities);
  const autoBackup = createAutoBackupFor(ref, () => flushDocument());
  // Un onglet enregistré sur le calendrier survit à sa coupure : l'URL est
  // ramenée sur l'éditeur, sinon elle promettrait une vue qui ne vient pas.
  if (!capabilities.getSnapshot().calendar && isCalendarUrl(new URL(location.href))) {
    history.replaceState(history.state, '', routeFor(new URL(location.href), false));
  }
  const isCalendarRoute = (): boolean =>
    capabilities.getSnapshot().calendar && isCalendarUrl(new URL(location.href));
  const isGalleryRoute = (): boolean => isGalleryUrl(new URL(location.href));
  const ai = createAiClient(ref);
  let selectionChannel: AbortController | undefined;
  let editAssistant: ReturnType<typeof pageEditorAssistant> | undefined;
  const activeEditable = (): boolean => !!ws.currentId && ws.currentId === pageFromUrl() &&
    ws.frame.element.isConnected && !ws.frame.element.inert && ws.access.canEdit(ws.currentId);
  const adoptIndex = (value: WorkspaceIndex): WorkspaceIndex => {
    const wasEditable = ws.access.canEdit(ws.currentId);
    ws.index = value;
    ws.access = pageAccess(ref, value.access);
    const editable = ws.access.canEdit(ws.currentId);
    if (ws.currentId && wasEditable !== editable) {
      ws.pageToolbar?.closeHistory();
      if (!editable) editAssistant?.cancel();
      const editor = ws.editor;
      if (editor) void editor.isReady.then(() => {
        if (ws.editor === editor) return editor.readOnly.set(!ws.access.canEdit(ws.currentId));
      }).catch(showError);
      ws.frame.element.toggleAttribute('data-desktop-read-only', !editable);
      ws.assistant.refreshPageActions();
    }
    return value;
  };
  /**
   * Étiquette chaque page racine avec sa section. La section est dérivée de
   * l'état de partage, jamais rangée dans la page : inviter quelqu'un fait
   * basculer la page tout seul, au prochain index reçu.
   */
  /** Personne ne peut rejoindre l'espace local de l'appareil : il ne propose pas d'invitation. */
  const shareable = ref.kind === 'remote' && !ref.embedded;
  mirrorProjectLinks();
  const refreshProjects = (): void => {
    if (ws.index) ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.currentId);
  };
  const withSections = (pages: DesktopPage[]): DesktopPage[] => {
    const tagged = pages.filter((page) => !page.databaseRowBody || !page.parentId).map((page) => ({ ...page, updatedAt: Math.max(page.updatedAt ?? 0, edits.at(page.id)), favorite: favorites.has(page.id), project: projectFor(workspaceKey(ref), page.id) !== undefined }));
    if (ref.kind !== 'remote') return tagged.map(page=>page.parentId ? page : {...page,section:'Privé'});
    if (!ws.index?.access) return tagged.map((page) => ({ ...page, section: page.parentId ? undefined : (shareable ? 'workspace' : 'Privé') }));
    const roots = tagged.filter((page) => !page.parentId);
    const labelled = new Map(groupPagesBySection(roots, ws.index.access, shareable)
      .flatMap((group) => group.pages.map((page) => [page.id, sectionNames[group.section]] as const)));
    return tagged.map((page) => labelled.has(page.id) ? { ...page, section: labelled.get(page.id) } : page);
  };
  const readOnly = (pageId: string): boolean => !ws.access.canEdit(pageId);
  const canCreateUnder = (parentId: string | null): boolean =>
    parentId ? ws.access.canEdit(parentId) : !ws.access.readOnlyWorkspace;
  /** Les pages Projet : créées à la racine, comme « Nouvelle page », sans les ouvrir. */
  const projectHost: ProjectHost = {
    scope: workspaceKey(ref),
    pages: () => (ws.index?.pages ?? []).filter((page) => !page.databaseRowBody),
    createPage: async (title) => {
      if (!ws.index || ws.metadataAction || !canCreateUnder(null)) return undefined;
      const page: DesktopPage = { ...localCreation(), id: crypto.randomUUID(), title, parentId: null };
      markEdit(page.id);
      ws.index.pages.push(page);
      refreshProjects();
      saveManifest();
      await ws.saveOrder;
      return ws.manifestFailed ? undefined : page.id;
    },
  };
  const addProjectPage = async (path: string): Promise<void> => {
    const id = await addProject(projectHost, path);
    refreshProjects();
    if (!id) throw new Error(shellText('Impossible de créer la page de ce projet.'));
    navigate(id, false, 'atelier');
  };
  // The add-cover button is re-appended whenever the core rebuilds the icon row, and
  // WebKit keeps `:hover` latched on a node moved under the cursor. See trackPageHeaderHover.
  trackPageHeaderHover(document);
  const pageListeners = new Map<string, Set<() => void>>();
  const status = document.createElement('div');
  status.setAttribute('data-desktop-status', '');
  status.setAttribute('role', 'status');
  status.textContent = shellText("Ouverture des pages…");

  let starters: ReturnType<typeof mountPageStarters> | undefined;
  let newPageToFocus: string | undefined;
  let stopMeasuringPageOpen: (() => void) | undefined;
  let stopWaitingForTitle: (() => void) | undefined;
  let closeTrash: (() => void) | undefined;
  const pageFromUrl = (): string | null => {
    const url = new URL(location.href);
    return libraryView(url) ? libraryPageId(url) : url.searchParams.get('page');
  };
  const navigate = (id: string, replace = false, view: PageView = 'document'): void => {
    const from = pageFromUrl();
    const url = pageUrlForView(new URL(location.href), id, view);
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    onRoute();
    // Notion ouvre une autre page à son début. Seul un vrai changement de page
    // remonte : corriger l'URL de la page courante laisse le lecteur où il est,
    // et la position par onglet, restaurée par shell.ts, n'est pas concernée.
    if (from !== id) window.scrollTo(0, 0);
  };
  /** Une source citée par l'assistant ouvre sa page, puis y rejoint le bloc cité. */
  const citations = createCitedBlockNavigator({
    navigate: (pageId) => navigate(pageId),
    remoteCanvas: ref.kind === 'remote' ? ws.pageCanvas : undefined,
    mountedEditor: (pageId) => ws.currentId === pageId ? ws.editor : null,
    generation: () => ws.generation,
  });
  /** The page the sync devtools panel is currently watching, in development. */
  let devtoolsPage: string | undefined;
  const renderDocumentStatus = (): void => {
    if (ref.kind !== 'remote' || !ws.currentId || ws.manifestFailed) return;
    const notice = documentSyncStatus(ws.documentStatus, ws.pendingManifests > 0);
    // The badge in the top bar carries this now. The element stays as the
    // accessible announcement and as the hook the tests and the devtools read
    // (`[data-sync-state]`), but it no longer prints a sentence on the page.
    status.setAttribute('data-sync-state', notice.state);
    status.toggleAttribute('data-error', notice.state === 'error' || notice.state === 'denied');
    ws.pageToolbar?.setSyncState(notice.state, ws.pendingManifests);
    // Vite resolves `import.meta.env.DEV` statically, so this whole block —
    // the dynamic import included — is dropped from a production build.
    if (import.meta.env.DEV && ws.currentId !== devtoolsPage) {
      const page = (devtoolsPage = ws.currentId);
      void import('./sync-devtools-panel').then(({ mountSyncDevtools }) => {
        // Mounted once per page; the panel polls these callbacks twice a
        // second, so the state stays live without re-rendering here.
        mountSyncDevtools({
          url: `${ref.server}/api/blok/sync/${page}`,
          state: () => documentSyncStatus(ws.documentStatus, ws.pendingManifests > 0).state,
          message: () => documentSyncStatus(ws.documentStatus, ws.pendingManifests > 0).message,
          queued: () => ws.pendingManifests,
        });
      });
    }
  };
  const saveManifest = (): void => {
    if (!ws.index) return;
    // Un tag, une icône, un titre, une page déplacée : tout cela vit dans
    // l'index et non dans les blocs d'une page, et ne passe donc jamais par
    // `markEdit`. Sans ce rappel, ajouter un tag ne déclenchait aucune
    // sauvegarde — mesuré en direct, et c'est exactement ce qu'on attend
    // d'une sauvegarde : qu'elle couvre tout ce qui change.
    autoBackup?.touch();
    // A title/cover callback can fire during a move. Snapshot its parent after
    // the queued move settles, so this write cannot undo a successful move.
    const snapshot = ws.movingPage ? undefined : JSON.stringify(ws.index);
    ws.pendingManifests++;
    renderDocumentStatus();
    ws.saveOrder = ws.saveOrder.catch(() => undefined).then(async () => {
      await repository.saveIndex(JSON.parse(snapshot ?? JSON.stringify(ws.index)) as WorkspaceIndex);
      ws.manifestFailed = false;
      ws.manifestError = undefined;
    }).catch((error: unknown) => {
      ws.manifestFailed = true;
      ws.manifestError = error;
      showError(error);
      throw error;
    }).finally(() => {
      ws.pendingManifests--;
      renderDocumentStatus();
    });
    void ws.saveOrder.catch(() => undefined);
  };
  const refreshRemoteManifest = async (signal?: AbortSignal): Promise<void> => {
    if (ref.kind !== 'remote' || !ws.index || ws.pendingManifests > 0 || ws.manifestFailed || ws.refreshingManifest || ws.metadataAction) return;
    ws.refreshingManifest = true;
    const original = ws.index;
    try {
      const updated = await repository.refreshIndex(() => !signal?.aborted && ws.pendingManifests === 0 && !ws.manifestFailed && !ws.metadataAction && ws.index === original, signal);
      if (!updated) return;
      const previousPage = calendar || currentLibrary() ? original.activeId : ws.currentId;
      if (updated.pages.some(page => page.id === previousPage)) updated.activeId = previousPage;
      // Retain the live page object: title/cover callbacks close over it.
      const live = original.pages.find((page) => page.id === ws.currentId);
      const remotePage = updated.pages.find((page) => page.id === ws.currentId);
      if (live && remotePage) {
        adoptRemoteFields(live, remotePage);
        updated.pages = updated.pages.map((page) => page.id === ws.currentId ? live : page);
      }
      adoptIndex(updated);
      ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
      ws.pageToolbar?.setBreadcrumbs(breadcrumbs(ws.currentId));
      for (const id of new Set([...original.pages.map((page) => page.id), ...ws.index.pages.map((page) => page.id)])) notifyPage(id);
      ws.refreshPagePresentation?.();
      if (library) {
        const peek = libraryPageId(new URL(location.href));
        if (peek && !ws.index.pages.some(page => page.id === peek)) {
          ++ws.generation;
          clearDocument();
          ws.pageCanvas.replaceChildren();
          routeLibraryPage(null, true);
        } else library.refresh();
      } else if (!currentLibrary() && !ws.index.pages.some((page) => page.id === ws.currentId)) onRoute();
    } catch (error) { if (!signal?.aborted && !ws.manifestFailed) showError(error); }
    finally { ws.refreshingManifest = false; }
  };
  const refreshDateTitles = (): void => {
    if (!ws.index || ref.kind === 'remote') return;
    const dateState = { changed: false };
    for (const page of ws.index.pages) {
      if (!page.titleDate) continue;
      const display = titleDateLabel(page.titleDate, new Date(), page.titleDateDisplay);
      const label = display === null ? null : `@${display}${page.titleDateSuffix ?? ''}`;
      if (label === null || label === page.title) continue;
      page.title = label;
      dateState.changed = true;
      notifyPage(page.id);
    }
    if (!dateState.changed) return;
    ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
    library?.refresh();
    ws.pageToolbar?.setBreadcrumbs(breadcrumbs(ws.currentId));
    const active = ws.index.pages.find((page) => page.id === ws.currentId);
    if (active?.titleDate && ws.editor) {
      ws.editor.title.set(active.title, { record: false });
      ws.titleDateMention?.refresh();
      document.title = active.title;
    }
    saveManifest();
  };
  const scheduleDateRefresh = (): void => {
    if (ws.dateTimer !== null) window.clearTimeout(ws.dateTimer);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    ws.dateTimer = window.setTimeout(() => {
      ws.dateTimer = null;
      refreshDateTitles();
      scheduleDateRefresh();
    }, midnight.getTime() - now.getTime() + 50);
  };
  const notifyPage = (id: string): void => { pageListeners.get(id)?.forEach((listener) => listener()); };
  const breadcrumbMenuHeading = (parentId: string | null | undefined, byId: Map<string, ShellPage>): string => {
    if (parentId) return byId.get(parentId)?.title ?? 'Pages';
    return ref.kind === 'remote' ? ref.name : 'Pages locales';
  };
  const breadcrumbs = (pageId: string): PageBreadcrumbItem[] => {
    if (!ws.index) return [];
    const pages = ws.index.pages;
    const byId = new Map(pages.map((page) => [page.id, page]));
    const seen = new Set<string>();
    const trail: ShellPage[] = [];
    const trailState = { page: byId.get(pageId) };

    while (trailState.page && !seen.has(trailState.page.id)) {
      trail.unshift(trailState.page);
      seen.add(trailState.page.id);
      trailState.page = trailState.page.parentId ? byId.get(trailState.page.parentId) : undefined;
    }
    const choicesFor = (parentId: string | null, selectedId: string, visited: Set<string> = new Set()): PageBreadcrumbChoice[] =>
      pages.filter((candidate) => candidate.parentId === parentId && !visited.has(candidate.id)).map((candidate) => {
        const children = choicesFor(candidate.id, pageId, new Set([...visited, candidate.id]));

        return {
          id: candidate.id, title: candidate.title, icon: candidate.icon,
          current: candidate.id === selectedId || candidate.id === pageId,
          ...(children.length ? { children } : {}),
          onOpen: () => navigate(candidate.id),
        };
      });
    return trail.map((item, position) => ({
      id: item.id, title: item.title, icon: item.icon,
      ...(position < trail.length - 1 ? { onOpen: () => navigate(item.id) } : {}),
      menuHeading: breadcrumbMenuHeading(item.parentId, byId),
      menu: choicesFor(item.parentId, item.id),
    }));
  };
  const showError = (error: unknown): void => {
    // Un retrait d'accès ferme la session en moins de cinq secondes côté
    // serveur. Le présenter comme une panne d'enregistrement laisserait croire
    // à un incident, et pousserait à réessayer pour rien.
    const refusal = error instanceof RepositoryHttpError && [401, 403, 404].includes(error.status)
      ? 'Accès refusé. Vérifiez votre connexion au compte et vos droits sur cet espace.'
      : describeAccessLoss(error);
    const conflict = error instanceof WorkspaceConflictError || error instanceof PageMoveConflict;
    status.textContent = refusal ?? (error instanceof PageMoveConflict ? error.message : conflict
      ? shellText("Conflit sur les pages de l’espace. Copiez vos changements avant de recharger pour comparer les versions.")
      : shellText("Enregistrement impossible : {v0}", {v0: String(error)}));
    status.setAttribute('data-error', '');
    status.setAttribute('data-sync-state', refusal ? 'denied' : conflict ? 'conflict' : 'error');
    if (ref.kind === 'remote' && ws.manifestFailed && ws.manifestError === error &&
        (error instanceof TypeError || (error instanceof RepositoryHttpError && (error.status >= 500 || error.status === 429)))) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = shellText("Réessayer");
      retry.addEventListener('click', () => {
        retry.disabled = true;
        saveManifest();
      });
      status.append(' ', retry);
    }
  };
  const iconValue = (icon: ReturnType<Blok['title']['icon']['get']>): string | undefined => {
    if (icon?.type === 'emoji') return icon.value;
    if (icon?.type === 'image') return icon.url;
    return undefined;
  };
  const syncPageIcon = (
    page: ShellPage,
    icon: ReturnType<Blok['title']['icon']['get']>,
    persist = true,
    adoptOnly = false,
  ): void => {
    if (!ws.index) return;
    const target = page;
    const next = nextPageIcon(target.icon, iconValue(icon), { adoptOnly });
    if (target.icon !== next) {
      target.icon = next;
      if (persist && !adoptOnly) markEdit(target.id);
      ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
      ws.pageToolbar?.setBreadcrumbs(breadcrumbs(ws.currentId));
      if (page.id === ws.currentId) ws.pageToolbar?.refreshActivity();
      if (persist) saveManifest();
      notifyPage(target.id);
    }
    onPageIcon(target.id, next ?? '');
  };
  const pageConfig: PageConfig = {
    createFromMention: true,
    todayMention: { label: shellText("Aujourd’hui"), heading: shellText("Date"), locale: shellLocale() },
    // Only a shared workspace has people to mention, and only those who can read the open page.
    ...(ref.kind === 'remote' ? { peopleMention: { heading: shellText("Personnes"), list: mentionPeople(
      new CloudClient({ origin: ref.server, ...('__TAURI_INTERNALS__' in window ? { sessionAdapter: nativeSessionAdapter(ref.server) } : {}) }),
      ref.workspaceId, () => ws.currentId) } } : {}),
    ...(capabilities.getSnapshot()['day-pages'] ? { openDay: (day: string) => openDay(day) } : {}),
    databasePages: true,
    search: async (query) => {
      if (!ws.index) return [];
      const needle = query.trim().toLocaleLowerCase();
      return ws.index.pages.filter((page) => page.title.toLocaleLowerCase().includes(needle)).slice(0, 40)
        .map((page) => ({ pageId: page.id, title: page.title,
          ...(page.icon ? { icon: pageIcon(page.icon) } : {}) }));
    },
    resolve: (id) => {
      const page = ws.index?.pages.find((item) => item.id === id);
      return page ? { title: page.title, ...(page.icon ? { icon: pageIcon(page.icon) } : {}) } : null;
    },
    subscribe: (id, listener) => {
      const listeners = pageListeners.get(id) ?? new Set<() => void>();
      listeners.add(listener);
      pageListeners.set(id, listeners);
      return () => { listeners.delete(listener); if (listeners.size === 0) pageListeners.delete(id); };
    },
    href: (id) => `?page=${encodeURIComponent(id)}`,
    pageIdFromHref: (href) => {
      const url = new URL(href);
      if (ref.kind === 'remote' && url.origin === ref.server) return pageIdForWorkspaceLink(ref, href);
      const link = webPageLink(url);
      return link?.origin === location.origin && (!link.local || ref.kind === 'local') && (!link.workspace || link.workspace === ref.id) ? link.id : null;
    },
    open: (id) => { if (ws.index?.pages.some((page) => page.id === id)) navigate(id); },
    create: async ({ pageId, title, parentId, document: initialDocument }) => {
      if (!ws.index || !canCreateUnder(parentId ?? ws.currentId ?? null)) throw new Error('Espace indisponible ou en lecture seule');
      if (ws.index.pages.some((page) => page.id === pageId)) throw new Error('Cette page existe déjà');
      const page: DesktopPage = { ...localCreation(), id: pageId, title: title?.trim() || shellText("Nouvelle page"), parentId: parentId ?? ws.currentId };
      if (initialDocument && ref.kind === 'local') await repository.writePage(pageId, JSON.stringify(initialDocument));
      ws.index.pages.push(page);
      ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
      saveManifest();
      await ws.saveOrder;
      if (initialDocument && ref.kind === 'remote') await repository.seedPage(pageId, initialDocument);
      if (!title && !initialDocument) newPageToFocus = pageId;
      notifyPage(pageId);
    },
  };
  const workspaceTools = toolsFor({
    ...desktopTools,
    code: { class: Code, config: {
      pageLinks: pageConfig,
      mindMap: capabilities.getSnapshot().mindmap,
      readMindMapSource: (pageId: string, blockId: string, signal: AbortSignal) =>
        ws.index?.pages.some(page => page.id === pageId) ? repository.readMindMapSource(pageId, blockId, signal) : Promise.resolve(null),
      openMindMapSource: (pageId: string, blockId: string) => {
        if (ws.index?.pages.some(page => page.id === pageId)) citations.open(pageId, blockId);
      },
    } },
  }, capabilities.getSnapshot());
  /** `fresh` : redemander l'empreinte même si la clé est déjà là. Un agent n'hérite pas d'un déverrouillage passé. */
  /** Les pages privées d'avant gardent « Page privée » dans l'index : avec la clé, leurs vrais titres redeviennent publics. */
  async function publishPrivateTitles(): Promise<void> {
    if (!privatePages?.isUnlocked() || !ws.index) return;
    const changed = await publishLegacyTitles(ws.index.pages, (id) => privatePages.titleOf(id));
    if (!changed.length || !ws.index) return;
    for (const id of changed) notifyPage(id);
    ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
    library?.refresh();
    ws.pageToolbar?.setBreadcrumbs(breadcrumbs(ws.currentId));
    saveManifest();
  }
  async function unlockPrivatePages(fresh = false): Promise<void> {
    if (!privatePages) throw new Error(shellText('Les pages privées demandent un espace sur ce Mac.'));
    if (!fresh && privatePages.isUnlocked()) return;
    if (await privatePages.unlock() === 'unlocked') {
      void publishPrivateTitles().catch(showError);
      return;
    }
    // Ne jamais initialiser une nouvelle clé à la place de celle de pages existantes.
    if (!ws.index) throw new Error(shellText('La page n’a pas fini de s’ouvrir. Réessayez.'));
    const sealed = ws.index.pages.filter((item) => item.sealed).map((item) => item.id);
    if (sealed.length) {
      const id = await privatePages.recoveryPageId(sealed);
      if (!id) throw new Error(shellText('Clé introuvable. Ces pages nécessitent le trousseau du Mac d’origine.'));
      const answer = await askPrivatePassword('recover');
      if (answer?.kind !== 'password') throw new Error(shellText('Déverrouillage annulé.'));
      await privatePages.recover(answer.password, id);
      void publishPrivateTitles().catch(showError);
      return;
    }
    const answer = await askPrivatePassword('create');
    if (!answer) throw new Error(shellText('Déverrouillage annulé.'));
    if (ws.index?.pages.some((item) => item.sealed)) throw new Error(shellText('La page n’a pas fini de s’ouvrir. Réessayez.'));
    await privatePages.setup(answer.kind === 'local' ? null : answer.password);
  }
  async function makePagePrivate(id: string, reveal = true): Promise<void> {
    const editor = ws.editor;
    const page = ws.index?.pages.find((item) => item.id === id);
    if (!privatePages || !editor || !page) return;
    await unlockPrivatePages();
    await editor.isReady;
    await editor.saver.flush();
    const data = await editor.save();
    await privatePages.makePrivate(id, { title: data.title ?? page.title, blocks: data.blocks });
    if (reveal) privatePages.reveal(id);
    // Le titre et l'icône restent dans la barre latérale : seul le contenu est chiffré.
    page.sealed = true;
    saveManifest();
    ws.currentId = '';
    await select(id);
  }
  /** La page est à l'écran et à jour avec le serveur : la chiffrer plus tôt chiffrerait une page à moitié reçue. */
  async function pageSynced(id: string): Promise<void> {
    for (let waited = 0; waited < 15_000; waited += 100) {
      if (ws.currentId === id && ws.editor && ws.documentStatus?.status === 'connected') return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(shellText('La page n’a pas fini de s’ouvrir. Réessayez.'));
  }
  // Ce qu'un agent peut demander sur une page privée. Rien ici ne s'exécute sans
  // l'empreinte donnée dans la fenêtre de demande, sauf l'écriture, qui exige
  // une page déjà déverrouillée, et ce qu'ouvre une session : après l'approbation
  // d'un déverrouillage, l'agent ouvre et crée des pages privées sans redemander,
  // tant que la clé est en mémoire et que la session dure.
  let agentSessionUntil = 0;
  const inAgentSession = (): boolean => Boolean(privatePages?.isUnlocked()) && Date.now() < agentSessionUntil;
  const agentRequests = !privatePages ? null : privateRequestHandler({
    journal: privateAgentJournal(workspaceKey(ref)),
    titleOf: async (id) => {
      // Le titre d'une page privée est en clair dans la barre latérale ; seule une page d'avant
      // (encore « Page privée ») a besoin de la clé pour le retrouver.
      const page = ws.index?.pages.find((item) => item.id === id);
      if (page?.title && page.title !== 'Page privée') return page.title;
      const known = page?.sealed && privatePages.isUnlocked() ? await privatePages.titleOf(id) : page?.title;
      return known || shellText('Page privée');
    },
    touchId: () => unlockPrivatePages(true),
    unlock: async (id) => {
      await privatePages.open(id);
    },
    makePrivate: async (id, { title, fresh }) => {
      if (fresh) {
        // Créée vide à l'instant par l'agent : rien à lire, elle part chiffrée avec son vrai titre.
        await privatePages.makePrivate(id, { title: title ?? '', blocks: [] });
        await privatePages.open(id);
        await refreshRemoteManifest();
        return;
      }
      if (!ws.index?.pages.some((item) => item.id === id)) await refreshRemoteManifest();
      if (!ws.index?.pages.some((item) => item.id === id) || readOnly(id)) throw new Error(shellText('Cette page ne peut pas être rendue privée ici.'));
      if (pageFromUrl() !== id) navigate(id);
      await pageSynced(id);
      await makePagePrivate(id, false);
    },
    startSession: (minutes) => { agentSessionUntil = Date.now() + minutes * 60_000; },
    activity: () => { privateActivity = Date.now(); },
    open: async (id) => {
      if (!inAgentSession()) return 'locked';
      await privatePages.open(id);
      return 'done';
    },
    create: async (id, title) => {
      if (!inAgentSession()) return 'locked';
      await privatePages.makePrivate(id, { title, blocks: [] });
      await privatePages.open(id);
      await refreshRemoteManifest();
      return 'done';
    },
    attach: async (id, file) => {
      if (!privatePages.isUnlocked()) return 'locked';
      const bytes = Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0));
      const blob = new Blob([bytes], { type: file.type });
      const editor = ws.currentId === id ? ws.editor : null;
      let current;
      if (editor) {
        await editor.isReady;
        await editor.saver.flush();
        const data = await editor.save();
        current = { title: data.title ?? '', blocks: data.blocks };
      }
      const { block } = await privatePages.attach(id, blob, file.name, current);
      if (editor) {
        ws.currentId = '';
        await select(id);
      }
      return { answer: 'done', detail: JSON.stringify({ ok: true, block, fileName: file.name, size: blob.size }) };
    },
    execute: async (id, batch, agent) => {
      if (!privatePages.isUnlocked()) return 'locked';
      const { editPrivatePage } = await import('./private-page-agent');
      const editor = ws.currentId === id ? ws.editor : null;
      // La page est ouverte : partir de ce que l'éditeur tient, comme pour une écriture.
      let current;
      if (editor) {
        await editor.isReady;
        await editor.saver.flush();
        const data = await editor.save();
        current = { title: data.title ?? '', blocks: data.blocks };
      } else current = await privatePages.open(id);
      const { result, page } = await editPrivatePage(current, JSON.parse(batch) as { commands: unknown[]; expectRevision?: string },
        { id: 'agent:' + agent, name: agent, kind: 'agent' });
      if (page) {
        await privatePages.save(id, page);
        if (editor) {
          ws.currentId = '';
          await select(id);
        }
      }
      // Le serveur prend un reçu de 48 Kio au plus : sans la copie des blocs modifiés s'il est trop long.
      const full = JSON.stringify(result);
      const detail = full.length > 40_000 && result.ok ? JSON.stringify({ ...result, blocks: undefined, moreBlocks: undefined }) : full;
      return { answer: result.ok ? 'done' : 'failed', detail: detail.slice(0, 40_000) };
    },
    write: async (id, markdown) => {
      if (!privatePages.isUnlocked()) return 'locked';
      const { markdownToBlocks } = await import('../../src/markdown');
      const blocks = await markdownToBlocks(markdown);
      const editor = ws.currentId === id ? ws.editor : null;
      if (!editor) {
        await privatePages.append(id, blocks);
        return 'done';
      }
      // La page est ouverte : partir de ce que l'éditeur tient, puis la relire.
      await editor.isReady;
      await editor.saver.flush();
      const data = await editor.save();
      await privatePages.append(id, blocks, { title: data.title ?? '', blocks: data.blocks });
      ws.currentId = '';
      await select(id);
      return 'done';
    },
    notify: (text) => {
      if (document.hasFocus()) return;
      void import('./cloud/system-notifications').then(async ({ bringWindowForward, sendSystemNotice, systemPermission }) => {
        // La demande n'attend qu'une minute : elle doit se voir même si Blok est derrière.
        await bringWindowForward();
        if (await systemPermission() === 'granted') await sendSystemNotice('private-agent-request', text);
      }).catch(() => { /* Sans notification, la demande reste à l'écran. */ });
    },
  });
  function listenToAgentRequests(): void {
    if (!agentRequests) return;
    let listening = new AbortController();
    const listen = (): void => {
      void servePrivateRequests((query, init) => repository.privateRequestChannel(query, init),
        (message) => agentRequests.handle(message),
        () => capabilities.getSnapshot()['private-pages-agent'], listening.signal, () => agentSessionMinutes.get());
    };
    // Le serveur lit la durée à la connexion : une nouvelle durée reconnecte le canal.
    agentSessionMinutes.subscribe(() => {
      listening.abort();
      listening = new AbortController();
      listen();
    });
    listen();
  }
  let privateSaving: Promise<void> | null = null;
  function lockPrivatePages(): void {
    if (!privatePages || privateSaving) return;
    // Verrouiller ferme aussi la session d'un agent.
    agentSessionUntil = 0;
    const id = ws.currentId;
    if (!privatePages.isVisible(id)) {
      void privatePages.lock().catch(showError);
      return;
    }
    const finish = concealPrivatePage(ws.pageCanvas, lockPrivatePages);
    document.title = ws.index?.pages.find((item) => item.id === id)?.title || shellText('Page privée');
    const pages = privatePages;
    const editor = ws.editor;
    // saver.flush attend les écritures des blocs. La persistance privée,
    // elle, est différée. Capturer son dernier état avant de retirer la clé.
    privateSaving = flushDocument().then(async () => {
      if (!editor || ws.editor !== editor || ws.currentId !== id || readOnly(id)) return;
      const data = await editor.save();
      await pages.save(id, { title: data.title ?? '', blocks: data.blocks }, false);
    }).then(() => {
      // La clé reste disponible pour la toute dernière frappe, puis disparaît
      // avant que la page soit remontée, même si le serveur est indisponible.
      const closing = pages.lock();
      void closing.catch(showError);
      finish(false);
      if (ws.currentId !== id) { privateSaving = null; return; }
      ws.generation++;
      clearDocument();
      ws.pageCanvas.replaceChildren();
      ws.assistant.refreshPageActions();
      privateSaving = null;
      void select(id).catch(showError);
    }, () => {
      privateSaving = null;
      finish(true);
    });
  }

  // Sans frappe, clic ni défilement pendant une minute, les pages privées se referment.
  // Sauf pendant la session d'un agent que la personne a approuvée : elle dure le temps
  // réglé, puis tout se referme.
  const PRIVATE_IDLE_LOCK = 60_000;
  let privateActivity = Date.now();
  function watchPrivateIdle(): void {
    if (!privatePages) return;
    const touch = (): void => { privateActivity = Date.now(); };
    for (const event of ['keydown', 'pointerdown', 'wheel', 'input'] as const) window.addEventListener(event, touch, { capture: true, passive: true });
    window.setInterval(() => {
      if (privateSaving || !privatePages?.isUnlocked() || Date.now() < agentSessionUntil) { touch(); return; }
      if (Date.now() - privateActivity >= PRIVATE_IDLE_LOCK) lockPrivatePages();
    }, 5_000);
  }

  const select = async (id: string): Promise<void> => {
    if (privateSaving) await privateSaving;
    if (!ws.index) return;
    const openTrace = ws.currentId === id ? undefined : startPageOpen();
    const openOrigin = ws.currentId ? 'navigation' : 'initial';
    refreshDateTitles();
    const request = ++ws.selection;
    if (ws.currentId !== id) {
      stopMeasuringPageOpen?.();
      await starters?.finalize();
      if (ws.selection !== request) return;
      editAssistant?.cancel();
      ws.assistant.refreshPageActions();
    }
    if (ws.currentId !== id && ref.kind === 'remote') {
      if (ws.editor) { await ws.editor.isReady; await ws.editor.saver.flush(); }
      if (ws.selection !== request) return;
      if (ws.index.access && !ws.index.access[id]) {
        // Creating a page acknowledges the index revision before its access
        // entry reaches this window. Get the server's decision before mounting.
        await ws.saveOrder;
        const index = ws.index;
        const access = await repository.readPageAccess(id);
        if (ws.selection !== request) return;
        if (ws.index === index) {
          index.access = { ...index.access, [id]: access };
          ws.access = pageAccess(ref, index.access);
        }
      }
    }
    if (ws.selection !== request) return;
    const page = ws.index.pages.find((item) => item.id === id);
    if (!page) return;
    const selectedPage = page;
    ws.index.activeId = id;
    if (ref.kind === 'local') saveManifest();
    ws.frame.setPages(withSections(ws.index.pages), id);
    if (!currentLibrary()) onPageIcon(id, page.icon ?? '');
    if (ws.currentId === id) {
      board?.setView(pageView(new URL(location.href)));
      // A new tab can display the already mounted editor without reloading its document.
      document.title = currentLibrary() ? brandedTitle('Bibliothèque') : page.title;
      ws.pageToolbar?.setBreadcrumbs(breadcrumbs(id));
      return;
    }
    // Ce qui attend part avec la fermeture : la derniere frappe doit etre
    // dans le depot, pas dans un minuteur qui ne sonnera jamais.
    void vault.flush();
    starters?.destroy(); starters = undefined;
    ws.currentId = id;
    recentPages.visit(id);
    ws.frame.element.toggleAttribute('data-desktop-read-only', readOnly(id));
    const turn = ++ws.generation;
    ws.pageActionObserver?.disconnect();
    ws.pageActionObserver = null;
    board?.destroy(); board = undefined;
    ws.pageToolbar?.destroy();
    ws.floatingToc?.destroy();
    ws.floatingToc = null;
    ws.titleDateMention?.destroy();
    ws.titleDateMention = null;
    pageTags?.destroy(); pageTags = undefined;
    pageBacklinks?.destroy(); pageBacklinks = undefined;
    selectionChannel?.abort();
    ws.editor?.destroy();
    ws.editor = null;
    ws.documentStatus = undefined;
    if (!ws.manifestFailed) {
      status.textContent = shellText("Ouverture de la page…");
      status.removeAttribute('data-sync-state');
      status.removeAttribute('data-error');
    }
    const article = document.createElement('article');
    article.setAttribute('data-desktop-document', '');
    const applyFullWidth = (): void => {
      const enabled = page.fullWidth === true;
      ws.pageCanvas.toggleAttribute('data-full-width', enabled);
      article.toggleAttribute('data-full-width', enabled);
      ws.editor?.width.set(enabled ? 'full' : 'narrow');
    };
    const viewControls = document.createElement('div');
    const toolbar = createPageToolbar(breadcrumbs(id), page.fullWidth === true, (enabled) => {
      if (readOnly(id)) return;
      page.fullWidth = enabled;
      applyFullWidth();
      saveManifest();
    }, '__TAURI_INTERNALS__' in window ? undefined : () => {
      ws.frame.toggleSidebar();
      onLayout(sidebar.getBoundingClientRect().width);
    }, ref.kind === 'remote' ? (anchor) => openPageSharing(ref, id, page.title, anchor, refreshRemoteManifest) : undefined, {
      viewControls,
      loadActivity: async signal => {
        if (ref.kind === 'remote') return repository.pageActivity(id, signal);
        const created = page.localCreation;
        const at = edits.at(id);
        return {created, edited: at && at > (created?.at ?? 0) ? {at, name: edits.author(id)} : created};
      },
      storedOnDevice: ref.kind === 'local',
      pageUrl: pageId => workspacePageLink(ref, pageId, pageView(new URL(location.href))),
      favorite: favorites.has(id),
      onFavorite: (value) => {
        favorites.set(id, value);
        if (ws.index) ws.frame.setPages(withSections(ws.index.pages), ws.currentId);
      },
      readOnly: readOnly(id),
      onHistory: ref.kind === 'remote' ? () => openPageHistory({
        base:ref.server+'/api/blok/sync/'+encodeURIComponent(id)+'/history', title:page.title,
        ticket:()=>repository.ticket(id), editable:()=>ws.currentId===id && !readOnly(id),
        flush:async()=>{
          const editor = ws.editor;
          if (!editor) return;
          await editor.isReady;
          if (ws.editor === editor && ws.currentId === id) await editor.saver.flush();
        },
      }) : undefined,
      onRename: focusTitle,
      onDuplicate: () => { void action({ id, type: 'duplicate' }).catch(showError); },
      onDelete: () => { void action({ id, type: 'delete' }).catch(showError); },
      // Couper la capacité retire « Rendre privée » ; les pages déjà chiffrées s'ouvrent encore.
      onMakePrivate: privatePages && capabilities.getSnapshot()['private-pages'] && !page.sealed && !readOnly(id) ? () => { void makePagePrivate(id).catch(showError); } : undefined,
      privatePageVisible: !!page.sealed && privatePages?.isVisible(id),
      onLockPrivate: privatePages?.isUnlocked() ? lockPrivatePages : undefined,
    });
    ws.pageToolbar = toolbar;
    applyFullWidth();
    const holder = document.createElement('div');
    article.append(holder);
    function focusTitle(): boolean {
      const title = holder.querySelector<HTMLElement>('[data-blok-page-title][contenteditable="true"]');
      if (!title || title.closest('[inert], [aria-busy="true"]')) return false;
      title.focus({ preventScroll: true });
      if (document.activeElement !== title) return false;
      window.getSelection()?.selectAllChildren(title);
      return true;
    }
    const cover = { node: null as HTMLElement | null, readOnly: false, rendered: undefined as PageCover | undefined, position: undefined as number | undefined, button: null as HTMLButtonElement | null };
    const tagAction = document.createElement('span');
    tagAction.className = 'page-tag-action-host';
    function changeCover(cover: PageCover | undefined): void {
      if (readOnly(id)) return;
      selectedPage.cover = cover;
      if (cover === undefined) selectedPage.coverPosition = undefined;
      if (ws.generation === turn) renderCover();
      saveManifest();
    }
    const attachPageActions = (): void => {
      const row = holder.querySelector<HTMLElement>('[data-blok-page-icon-row]');
      if (!row) return;
      if (!readOnly(id) && !isPageCover(page.cover)) {
        cover.button ??= createAddCoverButton(changeCover);
        if (cover.button.parentElement !== row) row.insertBefore(cover.button, tagAction.parentElement === row ? tagAction : null);
      } else {
        cover.button?.remove();
      }
      if (tagAction.parentElement !== row) row.append(tagAction);
      if (ws.pageActionObserver === null) {
        ws.pageActionObserver = new MutationObserver(() => {
          if (ws.generation === turn) attachPageActions();
        });
        ws.pageActionObserver.observe(row, { childList: true });
      }
    };
    const renderCover = (): void => {
      attachPageActions();
      article.toggleAttribute('data-has-cover', isPageCover(page.cover));
      if (isPageCover(page.cover)) {
        const position = typeof page.coverPosition === 'number' && Number.isFinite(page.coverPosition)
          ? Math.max(0, Math.min(100, page.coverPosition)) : 50;
        // Background metadata refreshes must preserve the open picker and its focus.
        const locked = readOnly(id);
        if (cover.node && cover.rendered === page.cover && cover.position === position && cover.readOnly === locked) return;
        cover.readOnly = locked;
        cover.rendered = page.cover;
        cover.position = position;
        const next = createPageCover(page.cover, position, changeCover, (value) => {
          if (readOnly(id)) return;
          page.coverPosition = value;
          cover.position = value;
          saveManifest();
        }, { upload: repository.uploadImage, resolveUrl: repository.assetUrl, readOnly: locked });
        if (cover.node) cover.node.replaceWith(next);
        else ws.pageCanvas.insertBefore(next, article);
        cover.node = next;
      } else {
        cover.node?.remove();
        cover.node = null;
      }
    };
    ws.refreshPagePresentation = () => { applyFullWidth(); renderCover(); ws.titleDateMention?.refresh(); pageTags?.refresh(); };
    ws.pageCanvas.replaceChildren(toolbar.element, article);
    if (newPageToFocus === id) ws.pageCanvas.scrollTop = 0;
    let privateDoc: PlainPage | null = null;
    if (page.sealed) {
      if (!privatePages?.isVisible(id)) {
        status.textContent = '';
        document.title = page.title || shellText('Page privée');
        ws.pageCanvas.scrollTop = 0;
        ws.refreshPagePresentation = applyFullWidth;
        renderLockedPage(holder, async () => {
          await unlockPrivatePages(true);
          if (ws.generation !== turn || ws.currentId !== id) return;
          privatePages?.reveal(id);
          ws.currentId = '';
          await select(id);
        }, page.title);
        ws.assistant.refreshPageActions();
        return;
      }
      privateDoc = await privatePages.open(id);
      if (ws.generation !== turn || !privatePages.isVisible(id)) return;
      // Une page rendue privée avant que les titres restent publics s'appelle encore « Page privée ».
      if (page.title === LEGACY_PRIVATE_TITLE) void publishPrivateTitles().catch(showError);
    }
    let boardEditorReady = false;
    board = mountPageWhiteboard({
      assets: {origin: ref.kind === 'remote' ? ref.server : undefined, resolve: repository.assetUrl},
      getEditor: () => boardEditorReady ? ws.editor : null,
      holder, controls: viewControls, initialView: pageView(new URL(location.href)),
      onViewChange: view => { rememberView(workspaceKey(ref), id, view); navigate(id, false, view); },
      atelier: () => {
        // Une sous-page sans lien propre ouvre le dossier de son plus proche ancêtre relié.
        const pages = new Map((ws.index?.pages ?? []).map(page => [page.id, page]));
        const project = resolveProjectLink(id, pageId => pages.get(pageId)?.parentId, projectLinks(workspaceKey(ref)));
        return {
          link: project?.link,
          inheritedFrom: project && project.ownerId !== id ? (pages.get(project.ownerId)?.title || shellText('Sans titre')) : undefined,
          api: nativeProjectApi(),
          terminals: nativeTerminalApi(),
          secrets: nativeSecretsApi(),
          demandes: nativeDemandesApi(),
          onLink: root => { linkProject(workspaceKey(ref), id, root); board?.refreshAtelier(); refreshProjects(); },
          onUnlink: () => { unlinkProject(workspaceKey(ref), id); board?.refreshAtelier(); refreshProjects(); },
        };
      },
    });
    renderCover();
    editAssistant = pageEditorAssistant(ai,
      () => ws.generation === turn && activeEditable(),
      () => localStorage.getItem(selectionKey(ref)),
      () => chatApproval(ref).read() === 'always');
    openTrace?.mark('browser.editor_startup');
    const instance = new Blok({
      holder,
      // The page spans its zone so a wide database can bleed past the text
      // (shell.css). Centring keeps the column where the 900px article put it.
      style: { contentAlign: 'center' },
      agent: ws.access.readOnlyWorkspace ? undefined : editAssistant.agent,
      readOnly: readOnly(id),
      tools: { ...workspaceTools,
        ...(canTranscribe() && {toggle: meetingNotesTool((blockId, audio) => {
          if (ws.generation === turn) starters?.startInBlock(blockId, audio);
        })}),
        database: {
          class: Database,
          config: {
            onRowPageShown: reportRowPageShown,
            // A row whose body moved to its own document (server migration 33)
            // opens that document here. A row without a pageId is untouched:
            // its body stays the child blocks it has always been.
            rowPages: createRowPages({
              documentId: (pageId) => ref.kind === 'local' && ref.id === 'default' ? pageId : `${workspaceKey(ref)}:${pageId}`,
              tools: workspaceTools,
              locale: shellLocale(),
              ...(ref.kind === 'remote'
                ? { remote: {
                  server: `${ref.server}/api/blok`,
                  ticket: (doc: string) => repository.ticket(doc),
                  user: { id: ref.accountId, name: ref.userName ?? ref.accountId },
                } }
                : { local: {
                  read: async (pageId: string) => {
                    const raw = await repository.readPage(pageId);

                    return raw ? JSON.parse(raw) as OutputData : null;
                  },
                  write: (pageId: string, data: OutputData) => repository.writePage(pageId, JSON.stringify(data)).then(() => { vault.touch(); }),
                } }),
            }),
            ...(ref.kind === 'remote' && {people: {me: () => ref.accountId, list: repository.listPeople}}),
            customEmojis: () => emojis.list(),
            coverGallery: COVER_GALLERY,
            uploadCover: (file: globalThis.File) => readCoverFile(file).then(repository.uploadImage),
          },
        },
        page: { class: Page, config: { ...pageConfig } },
        // Same config as `page`: without it config.open is undefined, the anchor keeps its
        // default behaviour and clicking reloads the whole app instead of navigating in place.
        // An agent can only insert this one — `page` needs a backend the MCP host does not have.
        'page-link': { class: PageLink, config: { ...pageConfig } },
      },
      theme: readAppearance(),
      i18n: {locale: shellLocale()},
      onChange: (_api, changes) => { if (ws.generation === turn) { if (isOwnBlockChange(changes)) markEdit(id); toolbar.refreshActivity(); } },
      placeholder: shellText('Appuyez sur / pour insérer des blocs'),
      pageTitle: {
        customEmojis: () => emojis.list(),
        placeholder: shellText("Nouvelle page"),
        onChange(title, change) {
          // Le vrai titre d'une page privée reste chiffré dans la page, jamais dans l'index.
          if (ws.generation !== turn || !ws.index || page.sealed) return;
          const next = title.trim() || 'Nouvelle page';
          if (page.titleDate && change.source === 'user') {
            const label = titleDateLabel(page.titleDate, new Date(), page.titleDateDisplay);
            const prefix = label === null ? '' : `@${label}`;
            const token = holder.querySelector('[data-desktop-title-date-token]');
            if (token && next.startsWith(prefix)) page.titleDateSuffix = next.slice(prefix.length);
            else {
              page.titleDate = undefined;
              page.titleDateDisplay = undefined;
              page.titleDateSuffix = undefined;
            }
          }
          if (page.title !== next) {
            if (change.source === 'user') markEdit(id);
            toolbar.refreshActivity();
          }
          page.title = next;
          holder.querySelector<HTMLElement>('[data-blok-page-title]')?.toggleAttribute('data-desktop-title-date', !!page.titleDate);
          toolbar.setBreadcrumbs(breadcrumbs(id));
          notifyPage(id);
          if (!currentLibrary()) document.title = next;
          ws.frame.setPages(withSections(ws.index.pages), id);
          if (ref.kind === 'local' || change.source !== 'remote') saveManifest();
        },
        onIconChange(icon, change) {
          if (ws.generation !== turn || !ws.index) return;
          article.toggleAttribute('data-has-page-icon', icon !== null);
          syncPageIcon(page, icon, ref.kind === 'local' || change.source !== 'remote');
        },
      },
      documentId: ref.kind === 'local' && ref.id === 'default' ? id : `${workspaceKey(ref)}:${id}`,
      ...(privateDoc ? { persistence: {
        // Hors de la salle de collaboration : chaque enregistrement repart chiffré.
        load: async () => ({ title: privateDoc.title, blocks: privateDoc.blocks }) as OutputData,
        async save(data: OutputData) {
          // Au changement de page, le dernier enregistrement différé de
          // l’éditeur précédent reste valable. Seul le verrou le remplace.
          if ((privateSaving && ws.currentId === id) || !privatePages?.isVisible(id)) return;
          await privatePages.save(id, { title: data.title ?? '', blocks: data.blocks });
        },
        onError: showError,
      } } : ref.kind === 'remote' ? {
        server: `${ref.server}/api/blok`,
        ticket: ({ doc }: { doc?: string; forceRefresh?: boolean }) => {
          const parent = doc === undefined || doc === id ? openTrace?.traceparent : undefined;
          if (!parent) return repository.ticket(doc ?? id);
          openTrace?.mark('browser.ticket');
          return repository.ticket(doc ?? id, parent).finally(() => openTrace?.mark('browser.after_ticket'));
        },
        user: { id: ref.accountId },
        collaboration: {
          doc: id,
          user: { name: ref.userName ?? ref.accountId },
          offline: false,
          onOpenPhase: openTrace?.onOpenPhase,
          onTransportSignal: collaborationTransportReporter(openTrace),
        },
      } : { persistence: {
        async load() {
          const raw = await repository.readPage(id);
          return raw ? JSON.parse(raw) as OutputData : null;
        },
        async save(data) {
          await repository.writePage(id, JSON.stringify(data));
          vault.touch();
        },
        onError: showError,
      } }),
    });
    ws.editor = instance;
    ws.assistant.refreshPageActions();
    instance.width.set(page.fullWidth === true ? 'full' : 'narrow');
    void instance.isReady.then(() => {
      if (ws.generation !== turn) return;
      if (ref.kind === 'remote' && ref.embedded && ref.device) {
        selectionChannel?.abort();
        selectionChannel = new AbortController();
        void serveEditorSelection(init => repository.selectionChannel(id,init), () => instance.agent.selection(), selectionChannel.signal);
      }
      stopMeasuringPageOpen = observePageOpen(holder, openTrace, openOrigin, ref.kind === 'remote',
        () => ws.generation === turn && pageFromUrl() === id && holder.isConnected);
      boardEditorReady = true;
      board?.refresh();
      instance.on('collaboration:status', (event:CollaborationStatusChangedPayload) => {
        if (ws.generation !== turn || ref.kind !== 'remote') return;
        toolbar.setPeers(event.status === 'connected' ? event.participants.filter(p=>p.present && !p.self)
          .map(p=>p.user.name || p.user.label || 'Anonyme') : []);
        ws.documentStatus = event;
        if (event.save?.state === 'blocked' || event.save?.state === 'quarantined') {
          console.warn('[collab] enregistrement impossible', event.save);
        }
        renderDocumentStatus();
      });

      const redactor = holder.querySelector<HTMLElement>('[data-blok-redactor]');
      if (redactor) ws.floatingToc = createFloatingToc(ws.pageCanvas, redactor);
      attachPageActions();
      if (ref.kind === 'local' && (!instance.title.get() || page.titleDate)) instance.title.set(page.title, { record: false });
      const title = holder.querySelector<HTMLElement>('[data-blok-page-title]');
      if (title) {
        pageBacklinks = mountPageBacklinks(title, {
          load: (signal) => repository.backlinks(id, (ws.index?.pages ?? []).map(({ id, title, icon }) => ({ id, title, ...(icon ? { icon } : {}) })), signal),
          open: (source, block) => {
            if (ws.index?.pages.some((item) => item.id === source)) citations.open(source, block);
          },
        });
        pageTags = mountPageTags(title, tagAction, {
          tags: () => readPageTags(page.tags),
          choices: () => workspaceTagNames(ws.index?.pages ?? []),
          canEdit: () => !readOnly(id),
          change: changes => {
            if (ws.generation !== turn || readOnly(id)) return;
            const before = readPageTags(page.tags);
            const tags = changePageTags(before, changes);
            if (tags.length > maxPageTags || (tags.length === before.length && tags.every((tag, index) => tag === before[index]))) return;
            page.tags = tags;
            if (ref.kind === 'local') markEdit(id);
            saveManifest();
            pageTags?.refresh();
            library?.refresh();
          },
        });
        const updateDateTitle = (): void => {
          const label = page.titleDate ? titleDateLabel(page.titleDate, new Date(), page.titleDateDisplay) : null;
          const next = label === null ? 'Nouvelle page' : `@${label}${page.titleDateSuffix ?? ''}`;
          page.title = next;
          instance.title.set(next);
          if (page.titleDate) title.setAttribute('data-desktop-title-date', page.titleDate);
          else title.removeAttribute('data-desktop-title-date');
          saveManifest();
        };
        ws.titleDateMention = bindTitleDateMention(title, {
          getDate: () => page.titleDate,
          getDisplay: () => page.titleDateDisplay ?? {},
          setDate: (value) => {
            if (!page.titleDate || value === null) page.titleDateSuffix = undefined;
            page.titleDate = value ?? undefined;
            if (value === null) page.titleDateDisplay = undefined;
            updateDateTitle();
          },
          setDisplay: (change: DateDisplayChange) => {
            const display = { ...page.titleDateDisplay };
            if ('dateFormat' in change) display.dateFormat = change.dateFormat;
            if ('timeFormat' in change) display.timeFormat = change.timeFormat;
            if ('timeZone' in change) {
              if (change.timeZone === null) delete display.timeZone;
              else display.timeZone = change.timeZone;
            }
            page.titleDateDisplay = display;
            updateDateTitle();
          },
          i18n: instance.i18n,
        });
      }
      // Load-time read only: on a remote page the document — and its icon —
      // lands after the editor is ready, so this must never clear (flash).
      const icon = instance.title.icon.get();
      article.toggleAttribute('data-has-page-icon', icon !== null);
      syncPageIcon(page, icon, ref.kind === 'local', true);
      toolbar.setBreadcrumbs(breadcrumbs(id));
      document.title = currentLibrary() ? brandedTitle('Bibliothèque') : page.title;
      if (ref.kind === 'local' && !ws.manifestFailed) status.textContent = '';
      citations.pageMounted(id, instance);
      starters = mountPageStarters(ws.pageCanvas, holder, instance, () => ws.currentId === id && !readOnly(id), !!editAssistant?.agent,
        canCreateUnder(null) ? () => ws.footer.dispatchEvent(new CustomEvent('blok:desktop-open-settings', { detail: 'import' })) : undefined, id);
      if (newPageToFocus === id && title && !readOnly(id)) {
        newPageToFocus = undefined;
        const focusAtTop = () => {
          if (!focusTitle()) return false;
          ws.pageCanvas.scrollTop = 0;
          return true;
        };
        if (focusAtTop()) return;
        // The first sync unlocks the title, then the loading animation releases the header.
        const observer = new MutationObserver(() => {
          if (ws.generation !== turn || !holder.isConnected || focusAtTop()) stop();
        });
        const stop = (): void => {
          observer.disconnect();
          document.removeEventListener('focusin', onFocus, true);
          if (stopWaitingForTitle === stop) stopWaitingForTitle = undefined;
        };
        const onFocus = (event: FocusEvent): void => {
          if (event.target !== title) stop();
        };
        stopWaitingForTitle?.();
        stopWaitingForTitle = stop;
        observer.observe(holder, { subtree: true, attributes: true, attributeFilter: ['contenteditable', 'aria-busy', 'inert'] });
        document.addEventListener('focusin', onFocus, true);
      }
    }).catch((error: unknown) => {
      if (ws.generation === turn) {
        reportPageOpenError(openTrace, openOrigin, error);
        stopMeasuringPageOpen?.();
        showError(error);
      }
    });
  };

  const duplicatePage = async (page: DesktopPage): Promise<'navigated' | 'pending'> => {
    if (ref.kind === 'remote') {
      const copy = {id: crypto.randomUUID(), title: shellText("{v0} (copie)", {v0: page.title}), parentId: page.parentId};
      if (ws.editor) { await ws.editor.isReady; await ws.editor.saver.flush(); }
      await ws.saveOrder;
      await repository.duplicatePage(page.id, copy);
      const refreshed = adoptIndex(await repository.loadIndex());
      ws.frame.setPages(withSections(refreshed.pages), refreshed.activeId);
      navigate(copy.id);
      return 'navigated';
    }
    if (!ws.index) return 'navigated';
    const copy: DesktopPage = { ...page, ...localCreation(), id: crypto.randomUUID(), title: shellText("{v0} (copie)", {v0: page.title}), titleDate: undefined, titleDateDisplay: undefined, titleDateSuffix: undefined };
    markEdit(copy.id);
    ws.index.pages.push(copy);
    saveManifest();
    void repository.readPage(page.id).then(async (raw) => {
      if (raw) {
        const data = JSON.parse(raw) as OutputData;
        await repository.writePage(copy.id, JSON.stringify({ ...data, id: copy.id, title: copy.title }));
      }
      navigate(copy.id);
    }).catch(showError);
    return 'pending';
  };

  const deletePage = (page: DesktopPage): void => {
    if (!ws.index || ws.index.pages.length === 1) return;
    const removed = new Set([page.id]);
    const removeState = { previous: -1 };
    while (removeState.previous !== removed.size) {
      removeState.previous = removed.size;
      ws.index.pages.forEach((item) => { if (item.parentId && removed.has(item.parentId)) removed.add(item.id); });
    }
    if (removed.size === ws.index.pages.length) return;
    ws.index.trash = [...(ws.index.trash ?? []), ...ws.index.pages.filter((item) => removed.has(item.id))];
    ws.index.pages = ws.index.pages.filter((item) => !removed.has(item.id));
    removed.forEach(notifyPage);
    const fallback = ws.index.pages[0];
    if (removed.has(ws.currentId) && fallback) navigate(fallback.id, true);
  };

  let pendingSearch: { recentIds?: string[] } | undefined;

  function showPageSearch(recentIds?: string[]): void {
    if (!ws.index) {
      pendingSearch = { recentIds };
      return;
    }
    ws.closeSearch?.();
    const pages = () => ws.index?.pages ?? [];
    ws.closeSearch = openPageSearch({
      workspaceName: ref.name, pages, onOpen: (id, view) => navigate(id, false, view), pageUrl,
      recentIds: recentIds ?? recentPages.ids, recentOnly: recentIds !== undefined,
      visitedAt: recentPages.visitedAt,
      pageLinkFromUrl: value => resolveWorkspacePageLink(ref, value),
      onOpenTab: (id, view) => {
        const page = pages().find(item => item.id === id);
        if (page) openPageTab(page, view);
      },
      chats: () => ws.assistant.searchableChats(),
      onOpenChat: id => ws.assistant.openChat(id),
      ...repository.pageSearch(pages),
    });
  }

  const openPageTab = (page: DesktopPage, view: PageView = 'document'): void => {
    if ('__TAURI_INTERNALS__' in window) {
      window.dispatchEvent(new CustomEvent('blok:desktop-new-tab', {
        detail: {id: page.id, title: page.title, icon: page.icon, view},
      }));
      return;
    }
    const url = pageUrlForView(new URL(location.href), page.id, view);
    window.open(url.href, '_blank', 'noopener,noreferrer');
  };

  const renamePage = (page: DesktopPage, title: string): void => {
    const target = page;
    markEdit(page.id);
    target.title = title;
    target.titleDate = undefined;
    target.titleDateDisplay = undefined;
    target.titleDateSuffix = undefined;
    notifyPage(target.id);
    if (ws.currentId === target.id) ws.editor?.title.set(title);
    else ws.pageToolbar?.setBreadcrumbs(breadcrumbs(ws.currentId));
  };

  const flushRemoteBeforeAction = async (command: SidebarAction): Promise<void> => {
    if (ref.kind !== 'remote' || !ws.editor || command.type === 'open-tab') return;
    await ws.editor.isReady;
    await ws.editor.saver.flush();
    await ws.saveOrder;
  };

  const movePage = async (id: string, originalParent: string | null, parentId: string | null): Promise<void> => {
    if (ws.metadataAction || !ws.index) return;
    const wasInert = ws.frame.element.inert;
    ws.frame.element.inert = true;
    ws.metadataAction = true;
    try {
      await flushRemoteBeforeAction({ type: 'move', id });
      await ws.saveOrder;
      const page = ws.index.pages.find((item) => item.id === id);
      if (!page || page.parentId !== originalParent) throw new PageMoveConflict();
      ws.movingPage = true;
      ws.pendingManifests++;
      renderDocumentStatus();
      try {
        const commit = repository.movePage(ws.index, id, parentId).then(() => { page.parentId = parentId; });
        ws.saveOrder = commit.catch(() => undefined);
        await commit;
        ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
        ws.pageToolbar?.setBreadcrumbs(breadcrumbs(ws.currentId));
        notifyPage(id);
      } finally {
        ws.movingPage = false;
        ws.pendingManifests--;
        renderDocumentStatus();
      }
    } finally {
      ws.frame.element.inert = wasInert;
      ws.metadataAction = false;
    }
    await refreshRemoteManifest();
  };

  const action = async (command: SidebarAction): Promise<void> => {
    if (command.type !== 'open-tab' && readOnly(command.id)) return;
    if (command.type === 'move') {
      const page = ws.index?.pages.find((item) => item.id === command.id);
      if (!page) return;
      const originalParent = page.parentId;
      ws.closeSearch?.();
      ws.closeSearch = openMovePicker({
        workspaceName: ref.name, sourceTitle: page.title, remote: ref.kind === 'remote',
        pages: () => ws.index?.pages ?? [],
        destinations: () => moveDestinations(ws.index?.pages ?? [], page.id, ws.access),
        onChoose: (parentId) => { void movePage(page.id, originalParent, parentId).catch(showError); },
      });
      return;
    }
    const wasInert = ws.frame.element.inert;
    if (ref.kind === 'remote') { ws.frame.element.inert = true; ws.metadataAction = true; }
    try {
      await flushRemoteBeforeAction(command);
      if (!ws.index) return;
      const page = ws.index.pages.find((item) => item.id === command.id);
      if (!page) return;
      if (command.type === 'rename') renamePage(page, command.title);
      else if (command.type === 'duplicate') { await duplicatePage(page); return; }
      else if (command.type === 'delete') deletePage(page);
      else if (command.type === 'open-tab') { openPageTab(page); return; }
      else return;
      ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
      saveManifest();
    } finally { ws.frame.element.inert = wasInert; ws.metadataAction = false; }
  };

  function openLibrary(view: LibraryView = 'recents'): void {
    const next = libraryUrl(new URL(location.href), view);
    if (location.href !== next.href) history.pushState(null, '', next);
    onRoute();
  }

  function openHome(): void {
    ws.assistant.close();
    if (!currentLibrary() && !isCalendarRoute() && !isGalleryRoute()) return;
    if (ws.index?.activeId) navigate(ws.index.activeId);
    else {
      history.pushState(null, '', editorUrl(new URL(location.href)));
      onRoute();
    }
  }

  function teamPageNavigation(): TeamPageNavigation {
    return {
      pages: () => ws.index?.pages ?? [],
      canEdit: (id) => ws.access.canEdit(id),
      open: async (id, signal) => {
        const visible = () => ws.index?.pages.some((page) => page.id === id);
        if (!visible()) { await ws.saveOrder; signal.throwIfAborted(); await refreshRemoteManifest(signal); }
        signal.throwIfAborted();
        if (!visible()) throw new CloudApiError(404, 'Page indisponible');
        navigate(id);
      },
    };
  }
  function manageTeamspaces(initialView?: 'create'): void {
    if (ref.kind !== 'remote') return;
    ws.footer.dispatchEvent(new CustomEvent('blok:desktop-open-settings', {detail: initialView === 'create' ? 'teams-create' : 'teams'}));
  }

  const teamspacePermission = { allowed: false, count: 0, pending: undefined as AbortController | undefined };
  const createTeamspace = () => manageTeamspaces('create');
  async function refreshTeamspacePermission() {
    if (!ws.frame.element.isConnected) return;
    teamspacePermission.pending?.abort();
    const request = new AbortController();
    teamspacePermission.pending = request;
    const directory = await repository.teamspaceDirectory(request.signal).catch(() => ({canCreate: false, count: 0}));
    if (request.signal.aborted || !ws.frame.element.isConnected) return;
    if (directory.canCreate === teamspacePermission.allowed && directory.count === teamspacePermission.count) return;
    teamspacePermission.allowed = directory.canCreate;
    teamspacePermission.count = directory.count;
    if (ws.index) ws.frame.setPages(withSections(ws.index.pages), currentLibrary() ? '' : ws.index.activeId);
    library?.refresh();
  }

  function openTrash(): void {
    if (ref.kind !== 'remote') return;
    closeTrash?.();
    closeTrash = openRemoteTrash(ref, () => ws.saveOrder, refreshRemoteManifest);
  }

  const openWorkspaceSettings = (panel: 'invites' | 'general' | 'backups') =>
    ws.footer.dispatchEvent(new CustomEvent('blok:desktop-open-settings', {detail: panel}));
  const teamspaceActions = [
    ...(ref.kind === 'remote' && ref.embedded && ref.device && ref.role === 'admin'
      ? [{name:'backup', title:shellText("Sauvegarde de l’espace"), run:() => openWorkspaceSettings('backups')}] : []),
    ...(ref.kind === 'remote' && ref.role === 'admin'
      ? [{name: 'invite', title: shellText("Inviter des membres"), run: () => openWorkspaceSettings('invites')}] : []),
    ...(ref.kind === 'remote' ? [
      {name: 'teams', title: shellText("Gérer les espaces d’équipe"), run: () => manageTeamspaces()},
      {name: 'trash', title: shellText("Corbeille"), run: openTrash},
    ] : []),
    {name: 'settings', title: shellText("Paramètres de l’espace"), run: () => openWorkspaceSettings('general')},
  ];
  const desktopDownloadUrl: unknown = import.meta.env.VITE_BLOK_DESKTOP_DOWNLOAD_URL;
  const createFrame = import.meta.env.VITE_SIDEBAR_TSX === '0' ? createPageFrame : createReactPageFrame;
  ws.frame = createFrame({
    loadingPages: true,
    teamspace: shareable ? { name: ref.name } : undefined,
    pages: [], activeId: '', collapsedByDefault: true, preferenceKey: workspaceKey(ref),
    recentIds: recentPages.ids,
    onRecentsChange: recentPages.save,
    onOpen: (id) => navigate(id),
    // La ligne d'un projet rouvre la dernière vue choisie, l'Atelier la première fois.
    onOpenProject: (id) => navigate(id, false, initialView({remembered: rememberedView(workspaceKey(ref), id), isProject: true, fallback: 'atelier'})),
    onAddProject: nativeBridge() ? addProjectPage : undefined,
    onCreate: (parentId) => createPage(parentId),
    calendarHref: '__TAURI_INTERNALS__' in window ? undefined : calendarUrl(new URL(location.href)).href,
    galleryHref: '__TAURI_INTERNALS__' in window ? undefined : galleryUrl(new URL(location.href)).href,
    onGallery: openGallery,
    onOpenLibrarySection: openLibrary,
    onDownloadDesktop: !('__TAURI_INTERNALS__' in window) && typeof desktopDownloadUrl === 'string' && desktopDownloadUrl.trim()
      ? () => window.location.assign(desktopDownloadUrl) : undefined,
    get canCreateTeamspace() { return teamspacePermission.allowed; },
    get hasTeamspaces() { return teamspacePermission.count > 0; },
    onCreateTeamspace: createTeamspace,
    onConnectCalendar: () => ws.footer.dispatchEvent(new CustomEvent('blok:desktop-open-settings', {detail: ref.kind === 'remote' ? 'calendar' : 'import'})),
    upcomingEvents: async (signal) => {
      const [{upcomingCalendarEvents}, {createCalendarStore}] = await Promise.all([import('./calendar-sources'), import('./calendar-store')]);
      signal.throwIfAborted();
      return upcomingCalendarEvents(createCalendarStore(ref), signal);
    },
    // Sans `onCalendar`, la sidebar laisse tomber d'elle-même son onglet, sa
    // section d'événements et son raccourci : rien à filtrer ailleurs.
    onCalendar: capabilities.getSnapshot().calendar
      ? () => ws.footer.dispatchEvent(new Event('blok:desktop-open-agenda'))
      : undefined,
    onCreatePrivate: () => createPage(null, ref.kind === 'remote'),
    onSearch: showPageSearch,
    onHome: openHome,
    onChat: () => {
      // The tab shows the conversations in the sidebar; the panel is opened
      // by picking one, or by starting another.
      ws.frame.setChatActive(true);
    },
    chats: () => ws.assistant.searchableChats(),
    onOpenChat: id => ws.assistant.openChat(id),
    onNewChat: () => {
      // Reachable from every tab, so it carries the tab with it: opening the
      // panel while the navigation still reads Home leaves the two disagreeing
      // about where the user is.
      ws.frame.setChatActive(true);
      ws.assistant.newChat();
    },
    onLibrary: () => openLibrary(),
    onInviteMembers: ref.kind === 'remote' && !ref.embedded && ref.role === 'admin'
      ? () => ws.footer.dispatchEvent(new CustomEvent('blok:desktop-open-settings', {detail: 'invites'})) : undefined,
    onTeamspaces: ref.kind === 'remote' ? () => openLibrary('teamspaces') : undefined,
    teamspaceActions,
    onTeamspaceMenu: (anchor) => {
      const menuState = { action: undefined as (() => void) | undefined, settled: false };
      const menu = new PopoverDesktop({ trigger: anchor, autoFocusFirstItem: true,
        items: teamspaceActions.map(({name, title, run}) => ({
          name, title, closeOnActivate: true, onActivate: () => { menuState.action = run; },
        })),
      });
      anchor.setAttribute('aria-expanded', 'true');
      menu.on('closed', () => {
        if (menuState.settled) return;
        menuState.settled = true;
        anchor.setAttribute('aria-expanded', 'false');
        // Release the menu's focus manager before handing focus to a modal.
        queueMicrotask(() => {
          menu.destroy();
          menuState.action?.();
        });
      });
      menu.show();
    },
    onAction: (command) => { void action(command).catch(showError); },
    pageUrl,
    availableActions: ['rename', 'move', 'duplicate', 'delete', 'open-tab'],
    canEdit: (id) => !readOnly(id),
    canCreate: canCreateUnder,
    onFavorite: (id, value) => {
      favorites.set(id, value);
      library?.refresh();
      if (ws.currentId === id) ws.pageToolbar?.setFavorite(value);
    },
  });
  ws.frame.element.append(status);
  const links = chatLinks(ref);
  ws.assistant = mountAgentAssistant({
    editorSlot: ws.pageCanvas,
    chatLinks: links,
    chatHistory: chatStore(ref, repository.chats),
    recordFeedback:(id,value)=>saveFeedback(ref,id,value),
    databases:{
      memory:databaseReadMemory(ref),
      currentPage:()=>ws.currentId || '',
      list:async signal=>{
        if (ref.kind==='remote') return repository.databaseCatalog(signal);
        const id=ws.currentId;
        const doc=await ws.editor?.save();
        signal.throwIfAborted();
        return id && id===ws.currentId ? describeDatabases(id,ws.index?.pages.find(p=>p.id===id)?.title || '',doc?.blocks) : [];
      },
      query:async (q,signal)=>{
        if (ref.kind==='remote') return repository.queryDatabase(q,signal);
        if(q.page!==ws.currentId) throw new Error('La page ouverte a changé.');
        const doc=await ws.editor?.save();
        signal.throwIfAborted();
        const db=describeDatabases(q.page,ws.index?.pages.find(p=>p.id===q.page)?.title || '',doc?.blocks).find(d=>d.id===q.database);
        if(!db || q.page!==ws.currentId) throw new Error('Base introuvable.');
        return queryDatabase(db,doc?.blocks,q);
      },
      open:(id,block)=>citations.open(id,block),
    },
    // Opening the panel is NOT picking a sidebar tab: the mascot button, a
    // quick action or a page starter all open it from wherever the user was,
    // and moving the navigation under them loses their place. The tab changes
    // only when something asks for it — the tab itself, or starting a chat.
    workspaceSearch: ref.kind === 'remote'
      ? { find: repository.searchSources, readablePages: repository.readableChatPages, open: (id: string, blockId?: string) => citations.open(id, blockId) }
      : undefined,
    getPageLinkIds: () => Array.from(ws.pageCanvas.querySelectorAll('[data-desktop-document] [data-blok-page-link-source]'),
      link => link.getAttribute('data-blok-page-link-source')!).filter(Boolean),
    getPageTitle: () => ws.index?.pages.find(page => page.id === ws.currentId)?.title || '',
    getPageText: () => ws.pageCanvas.querySelector('[data-desktop-document]')?.textContent?.slice(0, 100_000) ?? '',
    getPageImages: pageImageReader(() => ws.pageCanvas.querySelector('[data-desktop-document]')),
    openSettings: () => ws.footer.dispatchEvent(new Event('blok:desktop-open-ai-settings')),
    editPage: {
      available: () => !!editAssistant?.agent && activeEditable(),
      open: () => { if (activeEditable()) ws.editor?.agent.openAssistant(); },
    },
    ...createWorkspaceAssistant(ref),
  });
  const openLinkedChat = (id: string) => {
    if (links.read(id)) ws.assistant.openChat(id);
    else showError(new Error('Discussion introuvable dans cet espace sur cet appareil.'));
  };
  window.addEventListener('blok:open-linked-chat', event => {
    if (!ws.assistant.element.isConnected) return;
    event.preventDefault();
    openLinkedChat((event as CustomEvent<string>).detail);
  });
  const libraryHost = document.createElement('div');
  libraryHost.setAttribute('data-desktop-library-host', '');
  libraryHost.hidden = true;
  const libraryContent = document.createElement('div');
  libraryContent.setAttribute('data-library-content', '');
  libraryHost.append(libraryContent);
  ws.pageCanvas.before(libraryHost);
  ws.frame.canvas.append(ws.assistant.element);
  const chatUrl = new URL(location.href);
  const chatId = sessionStorage.getItem(pendingChat) || chatUrl.searchParams.get('chat');
  if (chatId) {
    sessionStorage.removeItem(pendingChat);
    chatUrl.searchParams.delete('chat');
    history.replaceState(history.state, '', chatUrl);
    queueMicrotask(() => openLinkedChat(chatId));
  }
  const calendarHost = document.createElement('section');
  calendarHost.setAttribute('data-desktop-calendar-app', '');
  calendarHost.hidden = true;
  libraryHost.before(calendarHost);
  const galleryHost = document.createElement('section');
  galleryHost.setAttribute('data-desktop-gallery-app', '');
  galleryHost.hidden = true;
  libraryHost.before(galleryHost);
  const sidebar = ws.frame.element.querySelector('[data-blok-sidebar]') as HTMLElement;
  const panel = ws.assistant.element.querySelector<HTMLElement>('[data-blok-agent-panel]');
  const assistantButton = createAssistantButton(() => {
    if (!panel || panel.hidden) ws.assistant.open();
    else ws.assistant.close();
  });
  ws.frame.canvas.append(assistantButton);
  if (panel) bindAssistantButton(assistantButton, panel, ws.frame.element);
  ws.footer = createDesktopFooter((mode) => ws.editor?.theme.set(mode), ref, ws.frame.headerActions, {
    flushForBackup: flushDocument,
    exportWorkspace: ref.kind === 'local' || ref.role === 'admin' ? async (options, signal) => {
      // Remote JSON exports read the saved projection, even when the active room is unavailable.
      if (ref.kind === 'local' || options.format !== 'json') await flushDocument();
      const {exportWorkspace} = await import('./workspace-export');
      return exportWorkspace(workspaceRepository(ref), options, signal);
    } : undefined,
    async onLanguageChange(locale) {
      await flushDocument();
      rememberShellLanguage(locale);
      sessionStorage.setItem('blok:desktop:pending-settings', 'preferences');
      location.reload();
    },
    footerHost: sidebar.querySelector<HTMLElement>('[data-desktop-footer]') ?? undefined,
    sidebarPreferences: ws.frame.sidebarPreferences, teamPages: teamPageNavigation(),
    importMarkdown: canCreateUnder(null) ? async (file: globalThis.File) => {
      if (!ws.index || !canCreateUnder(null)) throw new Error('Vous ne pouvez pas créer de page dans cet espace.');
      if (ws.metadataAction) throw new Error('Une modification est en cours dans cet espace. Réessayez dans un instant.');
      const archive = /\.zip$/i.test(file.name);
      if (!archive && !/\.(md|markdown|csv)$/i.test(file.name)) throw new Error('Choisissez un fichier Markdown, CSV ou ZIP.');
      if (archive && file.size > (64 << 20)) throw new Error('La taille maximale d’une archive ZIP est de 64 Mio.');
      if (!archive && file.size > (8 << 20)) throw new Error('Le fichier doit peser au maximum 8 Mio.');
      ws.metadataAction = true;
      try {
        if (ws.editor) { await ws.editor.isReady; await ws.editor.saver.flush(); }
        await ws.saveOrder;
        const source = archive ? await file.arrayBuffer() : await file.text();
        const attempt = await markdownImportAttempt(workspaceKey(ref), file.name, source);
        const id = typeof source === 'string'
          ? await repository.importMarkdown(attempt.id, file.name, source)
          : await repository.importArchive(attempt.id, file.name, source);
        const index = adoptIndex(await repository.loadIndex());
        if (!index.pages.some(page => page.id === id)) throw new Error('La page importée est inaccessible.');
        ws.frame.setPages(withSections(index.pages), index.activeId);
        if (ws.frame.element.isConnected && !ws.frame.element.closest('[hidden]')) navigate(id);
        attempt.complete();
      } finally { ws.metadataAction = false; }
    } : undefined,
  });
  ws.footer.addEventListener('blok:desktop-open-library', () => openLibrary());
  ws.footer.addEventListener('blok:desktop-open-agenda', () => {
    if (!capabilities.getSnapshot().calendar) return;
    if (isCalendarRoute() || !window.dispatchEvent(new Event('blok:open-calendar', {cancelable:true}))) return;
    history.pushState({fromBlokPage:true}, '', calendarUrl(new URL(location.href)));
    onRoute();
  });
  ws.footer.addEventListener('blok:desktop-open-trash', openTrash);
  ws.footer.addEventListener('blok:desktop-open-page', (event) => {
    const detail = (event as CustomEvent<{ pageId: string; seedWelcome?: boolean }>).detail;
    if (!detail?.pageId) return;
    const open = async (): Promise<void> => {
      if (ws.index?.pages.some((page) => page.id === detail.pageId)) {
        navigate(detail.pageId);
        return;
      }
      if (detail.seedWelcome) {
        const id = await seedWelcomeWorkspace();
        if (!id) return;
        const target = ws.index?.pages.some((page) => page.id === detail.pageId) ? detail.pageId : id;
        navigate(target);
      }
    };
    void open().catch(() => undefined);
  });
  if (!ws.footer.parentElement) sidebar.insertBefore(ws.footer, sidebar.querySelector('[data-blok-sidebar-edge]'));
  const observer = new ResizeObserver(() => onLayout(sidebar.getBoundingClientRect().width));
  observer.observe(sidebar);
  ws.frame.element.setAttribute('data-desktop-workspace', '');
  ws.frame.element.toggleAttribute('data-desktop-read-only', ws.access.readOnlyWorkspace);

  async function seedWelcomeWorkspace(): Promise<string | null> {
    if (!ws.index || ws.access.readOnlyWorkspace) return null;
    const workspaceId = ref.kind === 'remote' ? ref.workspaceId : ref.id;
    const key = workspaceKey(ref);
    const existing = ws.index.pages.find((page) => page.id === welcomePageId(workspaceId));
    if (existing) {
      markWelcomeSeeded(key);
      return existing.id;
    }
    const docs = buildWelcomeDocuments(workspaceId, ref.kind === 'remote' && ref.device === true);
    const welcomePage = docs.pages[0];
    if (!welcomePage) return null;
    // Captured so the callbacks below keep the non-null narrowing from the guard.
    const index = ws.index;
    const seeded = await seedWelcomeDocuments({
      docs,
      publishPages: (selectId) => {
        for (const page of docs.pages) {
          if (!index.pages.some((item) => item.id === page.id)) index.pages.push(page);
        }
        ws.frame.setPages(withSections(index.pages), selectId ?? index.activeId);
        saveManifest();
      },
      flushOrder: () => ws.saveOrder,
      seedDocument: async (pageId, document) => {
        if (ref.kind === 'remote') await repository.seedPage(pageId, document);
        else await repository.writePage(pageId, JSON.stringify(document));
      },
    });
    if (seeded) {
      markWelcomeSeeded(key);
      return welcomePage.id;
    }
    index.pages = index.pages.filter((page) => !docs.pages.some((item) => item.id === page.id));
    ws.frame.setPages(withSections(index.pages), index.activeId);
    saveManifest();
    try { await ws.saveOrder; } catch { /* keep empty */ }
    return null;
  }

  function clearDocument(): void {
    stopMeasuringPageOpen?.();
    stopMeasuringPageOpen = undefined;
    starters?.destroy(); starters = undefined;
    ws.pageActionObserver?.disconnect(); ws.pageActionObserver = null;
    board?.destroy(); board = undefined;
    ws.pageToolbar?.destroy(); ws.pageToolbar = null;
    ws.floatingToc?.destroy(); ws.floatingToc = null;
    ws.titleDateMention?.destroy(); ws.titleDateMention = null;
    pageTags?.destroy(); pageTags = undefined;
    pageBacklinks?.destroy(); pageBacklinks = undefined;
    ws.refreshPagePresentation = null;
    selectionChannel?.abort();
    ws.editor?.destroy(); ws.editor = null;
    ws.currentId = '';
    ws.documentStatus = undefined;
    if (!ws.manifestFailed) {
      status.textContent = '';
      status.removeAttribute('data-error');
      status.removeAttribute('data-sync-state');
    }
  }

  async function flushDocument(): Promise<void> {
    await starters?.finalize();
    editAssistant?.cancel();
    const editor = ws.editor;
    const id = ws.currentId;
    if (editor) {
      await editor.isReady;
      if (ref.kind === 'local') {
        const data = await editor.save();
        await repository.writePage(id, JSON.stringify(data));
      } else await editor.saver.flush();
    }
    await ws.saveOrder;
    if (ws.manifestFailed) throw ws.manifestError ?? new Error('Les pages de l’espace ne sont pas encore enregistrées.');
  }

  function toggleWorkspaceSidebar(): void {
    ws.frame.toggleSidebar();
    onLayout(sidebar.getBoundingClientRect().width);
  }

  function routeLibraryPage(id: string | null, replace = false): void {
    const url = libraryPageUrl(new URL(location.href), id);
    if (url.href !== location.href) {
      const fromPeek = !!libraryPageId(new URL(location.href));
      if (!id && !replace && fromPeek && history.state?.fromLibraryTable) {
        if (window.dispatchEvent(new Event('blok:return-from-library-peek', {cancelable: true}))) history.back();
        return;
      }
      if (replace || fromPeek) history.replaceState(id ? history.state : null, '', url);
      else history.pushState({fromLibraryTable: true}, '', url);
    }
    onRoute();
  }

  function routeLibrarySkill(id: string | null): void {
    const url = librarySkillUrl(new URL(location.href), id);
    if (url.href === location.href) return;
    if (!id && history.state?.fromLibrarySkills) {
      if (window.dispatchEvent(new Event('blok:return-from-library-peek', {cancelable: true}))) history.back();
      return;
    }
    if (id) history.pushState({fromLibrarySkills: true}, '', url);
    else history.replaceState(null, '', url);
    onRoute();
  }

  function getPeekNeighbors(): [string | undefined, string | undefined] {
    const ids = library?.getVisiblePageIds() ?? [];
    const index = ids.indexOf(libraryPageId(new URL(location.href)) ?? '');
    return index < 0 ? [undefined, undefined] : [ids[index - 1], ids[index + 1]];
  }

  function updatePeekNeighbors(): void {
    const [previous, next] = getPeekNeighbors();
    pageSheet?.setNeighbors(!!previous, !!next);
  }

  async function showLibrary(): Promise<void> {
    if (!ws.index) return;
    const url = new URL(location.href);
    const id = libraryPageId(url);
    if (id && !ws.index.pages.some(page => page.id === id)) {
      routeLibraryPage(null, true);
      return;
    }
    library?.refresh();
    if (openingLibrary === url.href || (library && openingLibrary === undefined && libraryPage === id)) {
      document.title = brandedTitle(librarySkillId(url) ?? 'Bibliothèque');
      return;
    }
    openingLibrary = url.href;
    const turn = ++libraryRequest;
    ++ws.selection;
    ws.pageCanvas.inert = true;
    try {
      const [, {mountWorkspaceLibrary}, sheetModule] = await Promise.all([
        flushDocument(), import('./workspace-library'), id ? import('./library-page-peek') : null,
      ]);
      if (turn !== libraryRequest || !currentLibrary()) return;
      if (!libraryHistory) {
        // Keep table order while paging through a peek. Actual visits still update global recents.
        libraryHistory = {ids: recentPages.ids, visits: new Map(ws.index.pages.map(page => [page.id, recentPages.visitedAt(page.id)]))};
      }
      if (id && libraryHistory && !libraryHistory.ids.includes(id) && !libraryHistory.visits.get(id)) {
        libraryHistory.ids.unshift(id);
        libraryHistory.visits.set(id, Date.now());
      }
      if (!library) {
        ws.frame.element.setAttribute('data-library-mode', '');
        ws.frame.element.querySelector('[data-blok-sidebar-library]')?.setAttribute('aria-current', 'page');
        if (window.matchMedia('(max-width: 640px)').matches && !sidebar.hasAttribute('data-collapsed')) toggleWorkspaceSidebar();
        libraryHost.hidden = false;
        library = mountWorkspaceLibrary(libraryContent, {
          workspaceName: ref.name,
          workspaceKey: workspaceKey(ref),
          pages: () => withSections(ws.index?.pages ?? []),
          recentIds: () => libraryHistory?.ids ?? recentPages.ids,
          visitedAt: page => libraryHistory ? libraryHistory.visits.get(page) : recentPages.visitedAt(page),
          view: () => currentLibrary() ?? 'recents', onViewChange: openLibrary,
          get hasTeamspaces() { return teamspacePermission.count > 0; },
          selectedPageId: () => libraryPageId(new URL(location.href)) ?? undefined,
          selectedSkillId: () => librarySkillId(new URL(location.href)),
          onOpenSkill: routeLibrarySkill,
          onVisiblePagesChange: () => queueMicrotask(updatePeekNeighbors),
          onClosePeek: () => routeLibraryPage(null),
          onOpen: page => {
            if (document.activeElement instanceof HTMLElement) peekReturnFocus = document.activeElement;
            routeLibraryPage(page);
          },
          onToggleSidebar: toggleWorkspaceSidebar,
          onCreate: ws.access.readOnlyWorkspace ? undefined : () => createPage(null, ref.kind === 'remote' && currentLibrary() === 'private'),
          get canCreateTeamspace() { return teamspacePermission.allowed; },
          onCreateTeamspace: createTeamspace,
        });
      }
      pageSheet?.destroy(); pageSheet = undefined;
      if (id && sheetModule) {
        await select(id);
        if (turn !== libraryRequest) return;
        ws.pageCanvas.inert = false;
        pageSheet = sheetModule.mountLibraryPageSheet(libraryHost, ws.pageCanvas, {
          pageId: id, title: ws.index.pages.find(page => page.id === id)?.title ?? '',
          onClose: () => routeLibraryPage(null), onOpenFullPage: () => navigate(id),
          onPrevious: () => { const [previous] = getPeekNeighbors(); if (previous) routeLibraryPage(previous); },
          onNext: () => { const [, next] = getPeekNeighbors(); if (next) routeLibraryPage(next); },
        });
        updatePeekNeighbors();
      } else {
        if (libraryPage && peekReturnFocus?.isConnected) peekReturnFocus.focus({preventScroll: true});
        peekReturnFocus = undefined;
        ++ws.generation;
        clearDocument();
        ws.pageCanvas.replaceChildren();
        ws.pageCanvas.removeAttribute('data-full-width');
        editAssistant = undefined;
        ws.frame.setPages(withSections(ws.index.pages), '');
        ws.assistant.refreshPageActions();
      }
      libraryPage = id;
      library.refresh();
      applyFavicon(undefined);
      document.title = brandedTitle(librarySkillId(new URL(location.href)) ?? 'Bibliothèque');
    } catch (error) {
      if (turn !== libraryRequest || !currentLibrary()) return;
      const last = ws.currentId || ws.index?.activeId;
      if (last) navigate(last, true);
      showError(error);
    } finally {
      if (turn === libraryRequest) { openingLibrary = undefined; ws.pageCanvas.inert = false; }
    }
  }

  async function showCalendar(): Promise<void> {
    if (!ws.index || calendar || openingCalendar !== undefined) return;
    const request = ++ws.selection;
    openingCalendar = request;
    ws.pageCanvas.inert = true;
    try {
      const [, { mountCalendar }, { createCalendarStore }, { createCalendarDirectory }] = await Promise.all([
        flushDocument(), import('./calendar-view'), import('./calendar-store'), import('./calendar-directory'),
      ]);
      if (ws.selection !== request || !isCalendarRoute()) return;
      ws.generation++;
      clearDocument();
      editAssistant = undefined;
      ws.assistant.refreshPageActions();
      ws.pageCanvas.removeAttribute('data-full-width');
      ws.pageCanvas.replaceChildren();
      calendar = mountCalendar(calendarHost, {
        workspaces: createCalendarDirectory(ref),
        onToggleSidebar: toggleWorkspaceSidebar,
        openWorkspacePage: (owner, id) => {
          if (workspaceKey(owner) === workspaceKey(ref)) navigate(id);
          else selectWorkspace(owner, id);
        },
        store: createCalendarStore(ref),
        get pages() { return ws.index?.pages ?? []; },
        canEdit: !ws.access.readOnlyWorkspace,
        openPage: (id) => { if (ws.index?.pages.some(page => page.id === id)) navigate(id); },
        ...(capabilities.getSnapshot()['day-pages'] ? { loadDay: dayLoader, openPageAt: dayOpener, ...(ws.access.readOnlyWorkspace ? {} : { createDayPage: dayCreator }) } : {}),
        onClose: () => {
          if (!window.dispatchEvent(new Event('blok:return-from-calendar', {cancelable:true}))) return;
          if (history.state?.fromBlokPage) { history.back(); return; }
          if (ws.index?.activeId) navigate(ws.index.activeId);
          else {
            const url = editorUrl(new URL(location.href));
            history.pushState(null, '', url);
            onRoute();
          }
        },
      });
      calendarHost.hidden = false;
      ws.frame.element.setAttribute('data-calendar-mode', '');
      ws.frame.setCalendarActive(true);
      ws.frame.element.toggleAttribute('data-desktop-read-only', ws.access.readOnlyWorkspace);
      applyFavicon(undefined);
      document.title = brandedTitle('Calendrier');
    } catch (error) {
      if (ws.selection !== request || !isCalendarRoute()) return;
      const previousPage = ws.currentId || ws.index?.activeId;
      if (previousPage) navigate(previousPage, true);
      showError(error);
    } finally {
      if (openingCalendar === request) {
        openingCalendar = undefined;
        ws.pageCanvas.inert = false;
      }
    }
  }

  function openGallery(): void {
    ws.assistant.close();
    if (isGalleryRoute()) return;
    history.pushState({fromBlokPage:true}, '', galleryUrl(new URL(location.href)));
    onRoute();
  }

  async function showGallery(): Promise<void> {
    if (!ws.index || gallery) return;
    const request = ++ws.selection;
    await flushDocument();
    if (ws.selection !== request || !isGalleryRoute() || gallery) return;
    ws.generation++;
    clearDocument();
    editAssistant = undefined;
    ws.assistant.refreshPageActions();
    ws.pageCanvas.removeAttribute('data-full-width');
    ws.pageCanvas.replaceChildren();
    const { mountGallery } = await import('./gallery-view');
    if (ws.selection !== request || !isGalleryRoute() || gallery) return;
    gallery = mountGallery(galleryHost, {
      load: (signal) => repository.gallery(ws.index?.pages ?? [], signal),
      open: (pageId, blockId) => {
        if (ws.index?.pages.some(page => page.id === pageId)) citations.open(pageId, blockId);
      },
      resolve: repository.assetUrl,
      ...(ref.kind === 'remote' && { preview: repository.linkPreview }),
    });
    galleryHost.hidden = false;
    ws.frame.element.setAttribute('data-gallery-mode', '');
    ws.frame.setGalleryActive(true);
    applyFavicon(undefined);
    document.title = brandedTitle('Assets');
  }

  function closeGallery(): void {
    if (!gallery) return;
    gallery.destroy();
    gallery = undefined;
    galleryHost.hidden = true;
    ws.frame.element.removeAttribute('data-gallery-mode');
    ws.frame.setGalleryActive(false);
  }

  async function showEmptyWorkspace(): Promise<void> {
    editAssistant?.cancel();
    editAssistant = undefined;
    ws.assistant.refreshPageActions();
    if (ws.editor) {
      await ws.editor.isReady;
      if (ref.kind === 'remote') await ws.editor.saver.flush();
    }
    if (ws.index?.pages.length || isCalendarRoute() || isGalleryRoute() || currentLibrary()) { onRoute(); return; }
    const key = workspaceKey(ref);
    if (shouldSeedWelcome({
      empty: true,
      seeded: hasWelcomeSeeded(key),
      viewer: ws.access.readOnlyWorkspace,
      remote: ref.kind === 'remote',
    })) {
      const seededId = await seedWelcomeWorkspace();
      if (isCalendarRoute() || isGalleryRoute() || currentLibrary()) return;
      if (seededId) {
        navigate(seededId);
        return;
      }
    }
    ws.generation++;
    ws.selection++;
    clearDocument();
    ws.pageCanvas.replaceChildren(createEmptyWorkspaceState(ws.access.readOnlyWorkspace, () => createPage(), {
      onCreateDatabase: () => createPage(null, false, true),
      onInvite: ref.kind === 'remote' && ref.role === 'admin' && !ref.embedded ? () => {
        ws.footer.dispatchEvent(new CustomEvent('blok:desktop-open-settings', { detail: 'invites' }));
      } : undefined,
      onGettingStarted: () => {
        void (async () => {
          const id = await seedWelcomeWorkspace();
          if (id) navigate(id);
        })().catch(() => undefined);
      },
    }));
    const url = new URL(location.href);
    if (url.searchParams.has('page')) { clearPageRoute(url); history.replaceState(null, '', url); }
    document.title = brandedTitle(ref.name);
  }

  function onRoute(): void {
    stopWaitingForTitle?.();
    if (isCalendarRoute() || isGalleryRoute() || currentLibrary() || pageFromUrl() !== newPageToFocus) newPageToFocus = undefined;
    closeTrash?.();
    closeTrash = undefined;
    if (!ws.index) return;
    if (!currentLibrary()) {
      if (openingLibrary !== undefined) { ++ws.selection; ++libraryRequest; openingLibrary = undefined; ws.pageCanvas.inert = false; }
      if (library) {
        pageSheet?.destroy(); pageSheet = undefined;
        libraryHistory = undefined; peekReturnFocus = undefined;
        library.destroy(); library = undefined; libraryPage = undefined; libraryHost.hidden = true;
        ws.frame.element.removeAttribute('data-library-mode');
        ws.frame.element.querySelector('[data-blok-sidebar-library]')?.removeAttribute('aria-current');
      }
    }
    if (!isGalleryRoute()) closeGallery();
    if (isCalendarRoute()) { void showCalendar(); return; }
    if (openingCalendar !== undefined) {
      ws.selection++;
      openingCalendar = undefined;
      ws.pageCanvas.inert = false;
    }
    if (calendar) {
      calendar.destroy();
      calendarHost.hidden = true;
      ws.frame.element.removeAttribute('data-calendar-mode');
      calendar = undefined;
      ws.frame.setCalendarActive(false);
    }
    if (isGalleryRoute()) { void showGallery().catch(showError); return; }
    if (currentLibrary()) { void showLibrary(); return; }
    if (!ws.index.pages.length) { void showEmptyWorkspace().catch(showError); return; }
    const id = pageFromUrl();
    const target = ws.index.pages.find((page) => page.id === id)?.id ?? ws.index.activeId;
    if (id !== target) {
      navigate(target, true);
      return;
    }
    const url = new URL(location.href);
    if (!explicitPageView(url)) {
      // Sans `?view`, la page reprend la dernière vue choisie avec le sélecteur.
      const pages = new Map(ws.index.pages.map(page => [page.id, page]));
      const isProject = !!resolveProjectLink(target, pageId => pages.get(pageId)?.parentId, projectLinks(workspaceKey(ref)));
      const view = initialView({remembered: rememberedView(workspaceKey(ref), target), isProject});
      if (view !== 'document') history.replaceState(history.state, '', pageUrlForView(url, target, view));
    }
    void select(target).catch((error) => {
      // Another tab or sidebar click can start a new navigation while the old
      // editor waits for its save receipt. Only roll back the route that failed.
      if (pageFromUrl() !== target) return;
      if (ws.currentId && pageFromUrl() !== ws.currentId) {
        const url = pageUrlForView(new URL(location.href), ws.currentId, board?.view);
        history.replaceState(null, '', url);
        ws.assistant.refreshPageActions();
      }
      showError(error);
    });
  }

  const openWorkspaceSearch = (): void => {
    if (ws.frame.element.isConnected && !document.querySelector('[aria-modal="true"]')) showPageSearch();
  };
  const openPreferences = (): void => {
    if (ws.frame.element.isConnected && !document.querySelector('[aria-modal="true"]')) {
      ws.footer.dispatchEvent(new Event('blok:desktop-open-preferences'));
    }
  };
  window.addEventListener('blok:desktop-preferences', openPreferences);
  window.addEventListener('blok:desktop-search', openWorkspaceSearch);
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || !ws.frame.element.isConnected || event.isComposing) return;
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
    if (event.key === ',') { event.preventDefault(); openPreferences(); }
    else if (['p', 'k'].includes(event.key.toLowerCase())) { event.preventDefault(); openWorkspaceSearch(); }
  });
  /** Les pages d'un jour, dans le fuseau de la personne. Stable : le calendrier s'en sert de dépendance. */
  function dayLoader(day: string) {
    return import('./day-pages').then(({ loadDayPages }) =>
      loadDayPages((method, path) => repository.privateRequest(method, path), day, Intl.DateTimeFormat().resolvedOptions().timeZone));
  }
  function dayOpener(pageId: string, blockId?: string): void {
    if (ws.index?.pages.some((page) => page.id === pageId)) citations.open(pageId, blockId);
  }
  /** Stable, comme `dayLoader` : la liste du calendrier se recharge quand il change. */
  function dayCreator(day: string): void {
    createPage(null, false, false, day);
  }
  /** Un @date ouvre sa journée : les pages de ce jour, ou de quoi créer la sienne. */
  function openDay(day: string): void {
    void import('./day-pages').then(({ openDayDialog }) => {
      openDayDialog(day, dayLoader, dayOpener,
        ws.access.readOnlyWorkspace ? undefined : dayCreator);
    }).catch(showError);
  }

  function createPage(parentId: string | null = null, privatePage = false, database = false, titleDate?: string): void {
    if (!ws.index || ws.metadataAction || !canCreateUnder(parentId)) return;
    const page: DesktopPage = { ...localCreation(), id: crypto.randomUUID(), title: database ? shellText("Nouvelle base de données") : shellText("Nouvelle page"), parentId, ...(privatePage ? { initialVisibility: 'private' as const } : {}), ...(titleDate ? { titleDate } : {}) };
    markEdit(page.id);
    ws.index.pages.push(page);
    saveManifest();
    void ws.saveOrder.then(async () => {
      if (ws.manifestFailed) return;
      if (database) {
        const document = { title: page.title, blocks: [{ id: crypto.randomUUID(), type: 'database', data: { initialView: 'table', fullPage: true } }] };
        if (ref.kind === 'remote') await repository.seedPage(page.id, document);
        else await repository.writePage(page.id, JSON.stringify(document));
      }
      if (privatePage) await refreshRemoteManifest();
      newPageToFocus = page.id;
      navigate(page.id);
    }).catch(showError);
  }

  return {
    element: ws.frame.element,
    hasPage: id => ws.index?.pages.some(page => page.id === id) ?? false,
    async start() {
      try {
        const loaded = adoptIndex(await repository.loadIndex());
        // Les espaces d'avant portent leurs images en base64 dans le JSON de
        // leurs pages. Sorties en fichiers une fois pour toutes, avant qu'un
        // depot git ne les voie : son historique ne s'allege jamais ensuite.
        // Attendu, pas lance en fond : l'editeur tient le document en memoire
        // des qu'il l'ouvre et le reecrit a la premiere frappe. Une migration
        // qui finit apres serait effacee par cette sauvegarde, et l'image
        // reviendrait en base64 dans le JSON.
        if (ref.kind === 'local') {
          await migrateLocalAssets(ref, loaded.pages.map(page => page.id), repository.uploadImage);
        }
        refreshDateTitles();
        ws.frame.setPages(withSections(loaded.pages), '');
        onRoute();
        // Une fois par chargement : les dossiers de ~/Blok/projets rejoignent leur page.
        void autoLinkProjects({ ...projectHost, canCreate: canCreateUnder(null) }).then(refreshProjects, () => {});
        if (pendingSearch && ws.frame.element.isConnected) {
          showPageSearch(pendingSearch.recentIds);
          pendingSearch = undefined;
        }
        scheduleDateRefresh();
        window.addEventListener('focus', refreshDateTitles);
        if (ref.kind === 'remote') {
          listenToAgentRequests();
          watchPrivateIdle();
          void refreshTeamspacePermission();
          window.addEventListener('focus', refreshTeamspacePermission);
          window.addEventListener('focus', () => { void refreshRemoteManifest(); });
          window.setInterval(() => { void refreshRemoteManifest(); }, 15_000);
          window.addEventListener('beforeunload', (event) => {
            const save = ws.documentStatus?.save?.state;
            if (ws.pendingManifests > 0 || ws.manifestFailed || save === 'blocked' || save === 'quarantined') {
              event.preventDefault();
            }
          });
        }
      } catch (error) {
        if (!ws.index) ws.frame.setPagesError?.();
        showError(error);
      }
    },
    async flush() {
      const wasInert = ws.frame.element.inert;
      ws.frame.element.inert = true;
      try {
        await flushDocument();
      } finally { ws.frame.element.inert = wasInert; }
      // Lancée sans être attendue : fermer l'app ne doit pas se mettre à
      // dépendre de GitHub. Si le processus part avant la fin, le dépôt
      // temporaire disparaît avec lui — l'envoi a eu lieu ou non, rien entre
      // les deux — et la prochaine frappe relancera la sauvegarde.
      void autoBackup?.flush();
    },
    onRoute,
    toggleSidebar() {
      ws.frame.toggleSidebar();
      onLayout(sidebar.getBoundingClientRect().width);
    },
    createPage,
  };
}
