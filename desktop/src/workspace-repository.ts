import { backlinksIn, type PageBacklink } from './page-backlinks';
import {shellText} from './shell-i18n';
import {pageActivity, type ActivityMetadata, type ActivityVersion} from './page-activity';
import { pageAccess } from './page-access';
import { moveDestinations, PageMoveConflict } from './page-move';
import { mergeWorkspaceIndex } from './workspace-merge';
import { loadIndex, parseWorkspaceIndex, peekFile, readFile, saveIndex, writeFile, type WorkspaceIndex, removeFile } from './storage';
import { nativeSessionAdapter } from './native-session';
import type { WorkspaceRef } from './workspace-registry';
import { resolveAssetReference, storeAsset, type AssetBridge } from './workspace-assets';
import { pageToMarkdown, markdownToPage } from './vault-format';
import { assetsOfPage, type GalleryAsset } from './gallery-data';
import type { OutputBlockData } from '../../types';

/** Tauri quand il est là. Dans un navigateur, il n'y a pas de disque. */
const assetBridge = (): AssetBridge | undefined =>
  (window as { __TAURI_INTERNALS__?: AssetBridge }).__TAURI_INTERNALS__;
export class RepositoryHttpError extends Error { constructor(public status: number, message = `Serveur indisponible (${status})`) { super(message); } }
const snapshot = (index: WorkspaceIndex): WorkspaceIndex => JSON.parse(JSON.stringify(index)) as WorkspaceIndex;
/** A repository owns one immutable identity, including all queued writes. */
export function workspaceRepository(workspace: WorkspaceRef) {
  const ref = Object.freeze({...workspace});
  let revision: number | null = null;
  let baseline: WorkspaceIndex | null = null;
  let acknowledged: WorkspaceIndex | null = null;
  const pageWrites = new Map<string, Promise<void>>();
  const base = ref.kind === 'remote' ? `${ref.server}/api/workspaces/${encodeURIComponent(ref.workspaceId)}` : '';
  async function requestResponse(url: string, init?: RequestInit, importErrors = false): Promise<Response> {
    const token = ref.kind === 'remote' && '__TAURI_INTERNALS__' in window ? await nativeSessionAdapter(ref.server).getToken() : null;
    const response = await fetch(url, { ...init, credentials: 'include', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers } });
    if (!response.ok) {
      const detail = importErrors && response.status === 422 ? await response.json().catch(() => null) : null;
      throw new RepositoryHttpError(response.status,typeof detail?.error === 'string' ? detail.error : undefined);
    }
    return response;
  }
  async function request<T>(url: string, init?: RequestInit, importErrors = false): Promise<T> {
    const response = await requestResponse(url, init, importErrors);
    return await response.json() as T;
  }
  async function searchSources(query: string, signal: AbortSignal, palette = false) {
    return (await request<{sources: {id: string; title: string; excerpt: string; blockId?: string; contextPageIds?: string[]; match?: 'fuzzy'}[]}>(`${base}/search`, {
      method: 'POST', body: JSON.stringify(palette ? {query, mode:'palette'} : {query}), signal,
    })).sources;
  }
  async function fetchPeople(signal?: AbortSignal) {
    if (ref.kind !== 'remote') return [];
    const result = await request<{members: {id: string; name: string; email: string}[]}>(base + '/members', {signal});
    return result.members.map(({id, name, email}) => ({id, name: name.trim() || email || 'Profil local'}));
  }
  let pendingPeople: ReturnType<typeof fetchPeople> | undefined;
  function listPeople(signal?: AbortSignal) {
    // Databases mounted together share the read. A caller that can cancel owns its request.
    if (signal) return fetchPeople(signal);
    pendingPeople ??= fetchPeople().finally(() => { pendingPeople = undefined; });
    return pendingPeople;
  }
  return {
    ref,
    searchSources,
    /** Les routes des pages privées : le serveur ne garde que l'enveloppe chiffrée. */
    async privateRequest(method: 'GET' | 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown): Promise<unknown> {
      // Un fichier chiffré part en octets bruts, pas en JSON.
      const raw = body instanceof Blob ? { body, headers: { 'Content-Type': 'application/octet-stream' } } : body === undefined ? {} : { body: JSON.stringify(body) };
      const response = await requestResponse(base + path, { method, ...raw });
      return response.status === 204 ? null : await response.json();
    },
    /** Les demandes d'un agent sur les pages privées : écoute (GET) et réponses (POST). */
    privateRequestChannel: (query: string, init: RequestInit) => requestResponse(base + '/private-requests' + query, init),
    selectionChannel: (page: string, init: RequestInit) => requestResponse(base + '/editor-selection/' + encodeURIComponent(page), init),
    /** The workspace's own store for assistant conversations. See chat-store.ts. */
    chats: {
      list: async (cursor?: string, signal?: AbortSignal) => ref.kind === 'remote'
        ? await request<import('./chat-store').ChatPage>(
            base + '/chats' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), {signal})
        : {chats: []},
      save: (id: string, turns: import('./chat-link').LinkedChat['turns']) =>
        request(base + '/chats/' + encodeURIComponent(id), {method: 'PUT', body: JSON.stringify({turns})}),
      forget: (id: string) => request(base + '/chats/' + encodeURIComponent(id), {method: 'DELETE'}),
    },
    async readableChatPages(ids: string[], signal: AbortSignal): Promise<string[]> {
      const readable: string[] = [];
      try {
        for (let i = 0; i < ids.length; i += 16) {
          const result = await request<{readable: string[]}>(base+'/search/access', {
            method:'POST', signal, body:JSON.stringify({ids:ids.slice(i, i + 16)}),
          });
          readable.push(...result.readable);
        }
        return readable;
      } catch (error) {
        // Older hosts expose the same authoritative page list through /index.
        if (!(error instanceof RepositoryHttpError) || ![404,405].includes(error.status)) throw error;
        const index = await request<WorkspaceIndex>(base+'/index', {signal, cache:'no-store'});
        const visible = new Set(index.pages.map(page => page.id));
        return ids.filter(id => visible.has(id));
      }
    },
    databaseCatalog: (signal:AbortSignal) => request<{databases:import('../../apps/service-node/src/shell/database-reader').DatabaseInfo[]}>(base+'/search/databases',{method:'POST',signal,body:JSON.stringify({action:'list'})}).then(r=>r.databases).catch(error=>{
      if(error instanceof RepositoryHttpError && [404,405].includes(error.status)) return [];
      throw error;
    }),
    queryDatabase: (q:import('../../apps/service-node/src/shell/database-reader').DatabaseQuery,signal:AbortSignal) =>
      request<import('../../apps/service-node/src/shell/database-reader').DatabaseResult>(base+'/search/databases',{method:'POST',signal,body:JSON.stringify({...q,action:'query'})}),
    /** Le droit d'en créer ET combien il en existe : une seule réponse les porte tous deux. */
    async teamspaceDirectory(signal: AbortSignal) {
      if (ref.kind !== 'remote') return {canCreate: false, count: 0};
      const directory = await request<{canCreate: boolean; teamspaces?: unknown[]}>(base + '/teamspaces', {signal});
      // Un lecteur ne crée rien, mais il appartient peut-être à une équipe.
      return {canCreate: ref.role !== 'viewer' && directory.canCreate === true, count: directory.teamspaces?.length ?? 0};
    },
    async pageActivity(id: string, signal: AbortSignal) {
      if (ref.kind !== 'remote') return {};
      const page = encodeURIComponent(id);
      const history = async () => {
        const {ticket} = await request<{ticket: string}>(base + '/ticket?doc=' + page, {signal});
        const response = await fetch(ref.server + '/api/blok/sync/' + page + '/history?by=actor', {
          headers: {Authorization: 'Bearer ' + ticket}, credentials: 'omit', signal, cache: 'no-store',
        });
        if (response.status === 501 || response.status === 404) return [];
        if (!response.ok) throw new RepositoryHttpError(response.status);
        return (await response.json() as {versions: ActivityVersion[]}).versions;
      };
      const [metadata, versions] = await Promise.all([
        request<ActivityMetadata>(base + '/pages/' + page + '/activity', {signal, cache:'no-store'}).catch(error => {
          if (error instanceof RepositoryHttpError && error.status === 404) return null;
          throw error;
        }),
        history(),
      ]);
      const names = new Map<string, string>();
      if (metadata?.createdBy || metadata?.editedBy || versions.some(v => v.actors.length)) {
        const people = await listPeople(signal).catch(() => []);
        for (const member of people) names.set(member.id, member.name);
        if (!names.get(ref.accountId)) names.set(ref.accountId, ref.userName || shellText('Vous'));
      }
      return pageActivity(metadata, versions, names);
    },
    listPeople,
    // One cache per open palette, scoped to this local workspace. A new search
    // session sees subsequent disk edits. Remote previews always require a fresh ACL check.
    pageSearch(pages: () => WorkspaceIndex['pages']) {
      const texts = new Map<string, string>();
      async function diskText(id: string, signal: AbortSignal): Promise<string> {
        signal.throwIfAborted();
        const cached = texts.get(id);
        if (cached !== undefined) return cached;
        const [raw, {blocksToPlainText}] = await Promise.all([peekFile(id, ref), import('@bloklabs/core/view')]);
        signal.throwIfAborted();
        const text = raw ? blocksToPlainText(JSON.parse(raw)) : '';
        texts.set(id, text);
        return text;
      }
      return {
        async preview(id: string, signal: AbortSignal): Promise<string> {
          if (!pages().some(page => page.id === id)) return '';
          if (ref.kind === 'local') return (await diskText(id, signal)).slice(0,1600);
          // Older remote servers return the authorized document for this same URL.
          type Document = NonNullable<Parameters<typeof import('@bloklabs/core/view').blocksToPlainText>[0]>;
          const result = await request<{excerpt: string} | Document | null>(`${base}/pages/${encodeURIComponent(id)}?preview=1`, {signal});
          if (!result) return '';
          if ('excerpt' in result && typeof result.excerpt === 'string') return result.excerpt;
          const {blocksToPlainText} = await import('@bloklabs/core/view');
          return 'blocks' in result ? blocksToPlainText(result).slice(0,1600) : '';
        },
        async searchContent(query: string, signal: AbortSignal) {
          if (ref.kind === 'remote') return searchSources(query, signal, true);
          const needle = query.trim().toLocaleLowerCase();
          const matches: {id:string; excerpt:string}[] = [];
          if (!needle) return matches;
          for (const {id} of pages()) {
            const text = await diskText(id, signal);
            const hit = text.toLocaleLowerCase().indexOf(needle);
            if (hit >= 0) matches.push({id, excerpt:text.slice(Math.max(0,hit-75),hit+needle.length+175)});
            if (matches.length === 40) break;
          }
          return matches;
        },
      };
    },
    async loadIndex(): Promise<WorkspaceIndex> {
      if (ref.kind === 'local') return loadIndex(ref);
      const value = await request<WorkspaceIndex & { revision: number }>(`${base}/index`);
      revision = value.revision;
      const index = { pages: value.pages, trash: value.trash ?? [], activeId: value.pages[0]?.id ?? '', access: value.access };
      baseline = snapshot(index); acknowledged = snapshot(index);
      return index;
    },
    async readPageAccess(id: string) {
      if (ref.kind !== 'remote') throw new Error('Remote operation only');
      const index = await request<WorkspaceIndex>(`${base}/index`);
      const entry = index.access?.[id];
      if (!entry) throw new Error('Page not found');
      return entry;
    },
    async refreshIndex(accept: () => boolean, signal?: AbortSignal): Promise<WorkspaceIndex | null> {
      if (ref.kind !== 'remote') return null;
      const value = await request<WorkspaceIndex & {revision: number}>(`${base}/index`, {signal});
      // A focus refresh can finish after our PUT has already committed. Its older
      // snapshot would rewind both the sidebar and the next conditional write.
      if (!accept() || (revision !== null && value.revision < revision)) return null;
      revision = value.revision;
      const index = {pages:value.pages,trash:value.trash ?? [],activeId:value.pages[0]?.id ?? '',access:value.access};
      baseline = snapshot(index); acknowledged = snapshot(index);
      return index;
    },
    async saveIndex(value: WorkspaceIndex): Promise<WorkspaceIndex> {
      if (ref.kind === 'local') { await writeFile('index', JSON.stringify(value), ref); return value; }
      if (revision === null || !baseline || !acknowledged) throw new Error('L’espace doit être chargé avant son enregistrement');
      const intent = snapshot(value);
      let merged = mergeWorkspaceIndex(baseline, intent, acknowledged);
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const next = await request<{ revision: number }>(`${base}/index`, { method: 'PUT', body: JSON.stringify({ pages: merged.pages, trash: merged.trash ?? [], revision }) });
          revision = next.revision;
          baseline = intent; acknowledged = snapshot(merged);
          return merged;
        } catch (error) {
          if (!(error instanceof RepositoryHttpError) || error.status !== 409 || attempt === 3) throw error;
          const fresh = await request<WorkspaceIndex & {revision: number}>(`${base}/index`);
          revision = fresh.revision;
          acknowledged = {pages:fresh.pages,trash:fresh.trash ?? [],activeId:fresh.pages[0]?.id ?? ''};
          merged = mergeWorkspaceIndex(baseline, intent, acknowledged);
        }
      }
      throw new Error('L’espace change trop rapidement. Réessayez.');
    },
    async movePage(index: WorkspaceIndex, sourceId: string, parentId: string | null): Promise<void> {
      const source = index.pages.find((page) => page.id === sourceId);
      if (!source) throw new PageMoveConflict();
      const originalParent = source.parentId;
      const intent = snapshot(index);
      intent.pages.find((page) => page.id === sourceId)!.parentId = parentId;
      const fresh = ref.kind === 'remote' ? await request<WorkspaceIndex & {revision: number}>(`${base}/index`) : undefined;
      const current = fresh ?? index;
      const page = current.pages.find((item) => item.id === sourceId);
      if (!page || page.parentId !== originalParent || !moveDestinations(current.pages, sourceId, pageAccess(ref, current.access)).has(parentId)) {
        throw new PageMoveConflict();
      }
      if (!fresh) { await writeFile('index', JSON.stringify(intent), ref); return; }
      // A move can change inherited rights. Revalidate against this exact index
      // revision and let the user pick again if a concurrent edit wins.
      const pages = fresh.pages.map((item) => item.id === sourceId ? { ...item, parentId } : item);
      try {
        const saved = await request<{revision: number}>(`${base}/index`, {
          method: 'PUT', body: JSON.stringify({ pages, trash: fresh.trash ?? [], revision: fresh.revision }),
        });
        revision = saved.revision;
        baseline = intent;
        acknowledged = snapshot({ ...fresh, pages, activeId: intent.activeId });
      } catch (error) {
        if (error instanceof RepositoryHttpError && error.status === 409) throw new PageMoveConflict();
        throw error;
      }
    },
    async loadExportIndex(signal: AbortSignal): Promise<WorkspaceIndex> {
      if (ref.kind === 'remote') return request<WorkspaceIndex>(base + '/export/index', {signal});
      const index = parseWorkspaceIndex(await peekFile('index', ref));
      if (!index) throw new Error('Impossible de lire les pages de cet espace.');
      return index;
    },
    async readExportPageJson(id: string, privatePages: boolean, signal: AbortSignal): Promise<string> {
      if (ref.kind === 'local') return (await peekFile(id, ref)) || 'null';
      const url = `${base}/export/pages/${encodeURIComponent(id)}?private=${privatePages ? '1' : '0'}`;
      return (await requestResponse(url, { signal })).text();
    },
    /**
     * Une page, d'ou qu'elle vienne.
     *
     * Le `.md` d'abord : c'est la forme qui se lit dans un diff git. Le
     * `.json` ensuite, pour les pages ecrites avant la migration — aucune ne
     * doit devenir illisible parce que le format a change.
     */
    readPage(id: string) {
      if (ref.kind !== 'local') throw new Error('Remote documents require collaboration');
      return (pageWrites.get(id) ?? Promise.resolve()).then(async () => {
        const written = await readFile(id, ref, 'md');
        if (written !== null) return JSON.stringify(markdownToPage(written));
        return await readFile(id, ref);
      });
    },
    /**
     * Chaque image, vidéo, fichier et lien de l'espace, avec sa page. Un espace
     * distant les liste côté serveur en une requête ; un espace local n'a que ses
     * fichiers, et la galerie les lit un par un, avec les mêmes règles.
     */
    async gallery(pages: readonly { id: string; title: string }[], signal: AbortSignal): Promise<GalleryAsset[]> {
      if (ref.kind === 'remote') return (await request<{ assets: GalleryAsset[] }>(`${base}/gallery`, { signal, cache: 'no-store' })).assets;
      const assets: GalleryAsset[] = [];
      for (const page of pages) {
        signal.throwIfAborted();
        const document = JSON.parse((await this.readPage(page.id)) ?? 'null') as { blocks?: { id?: string; type: string; data?: Record<string, unknown> }[] } | null;
        assets.push(...assetsOfPage(page, document?.blocks ?? []));
      }
      return assets;
    },
    /**
     * Les pages qui pointent vers `target` (mentions et blocs de lien). Un espace distant les
     * demande au serveur, qui applique les droits ; un espace local lit ses fichiers.
     */
    async backlinks(target: string, pages: readonly { id: string; title: string; icon?: string }[], signal: AbortSignal): Promise<PageBacklink[]> {
      if (ref.kind === 'remote') return (await request<{ backlinks: PageBacklink[] }>(`${base}/pages/${encodeURIComponent(target)}/backlinks`, { signal, cache: 'no-store' })).backlinks;
      return backlinksIn(pages, (id) => this.readPage(id), target, signal);
    },
    /** La carte d'un lien de la galerie ; le serveur la demande une fois pour tous. */
    async linkPreview(link: { url: string; pageId: string }): Promise<{ title?: string; image?: string; favicon?: string; domain?: string }> {
      if (ref.kind !== 'remote') return {};
      return request(`${base}/gallery/preview?url=${encodeURIComponent(link.url)}&page=${encodeURIComponent(link.pageId)}`);
    },
    async readMindMapSource(id: string, blockId: string, signal: AbortSignal): Promise<string | null> {
      type Document = { blocks?: { id?: string; type?: string; data?: { code?: unknown; language?: unknown } }[] };
      const document = ref.kind === 'remote'
        ? await request<Document | null>(`${base}/pages/${encodeURIComponent(id)}`, { signal, cache: 'no-store' }).catch((error: unknown) => {
          if (error instanceof RepositoryHttpError && [401, 403, 404].includes(error.status)) return null;
          throw error;
        })
        : JSON.parse((await this.readPage(id)) ?? 'null') as Document | null;
      const block = document?.blocks?.find(item => item.id === blockId && item.type === 'code');
      return block?.data?.language === 'mind-elixir' && typeof block.data.code === 'string' ? block.data.code : null;
    },
    /**
     * Une page s'ecrit en Markdown, pour qu'un commit se lise. Ce que le
     * Markdown ne sait pas dire part entier en JSON, dans une cloture : le
     * format est eprouve sans perte, bloc par bloc.
     */
    writePage(id: string, data: string) {
      if (ref.kind !== 'local') throw new Error('Remote documents require collaboration');
      const pending = (pageWrites.get(id) ?? Promise.resolve()).then(async () => {
        const document = (() => {
          try {
            return JSON.parse(data) as { title?: string; blocks?: OutputBlockData[] };
          } catch {
            return null;
          }
        })();
        // Ce qui ne se lit pas comme un document s'ecrit tel quel, en JSON.
        // Refuser de l'ecrire perdrait la page pour de bon ; mieux vaut la
        // garder sous sa forme d'origine que de la laisser tomber.
        if (document === null || !Array.isArray(document.blocks)) {
          await writeFile(id, data, ref);
          return;
        }
        await writeFile(id, pageToMarkdown({ id, title: document.title ?? '', blocks: document.blocks }), ref, 'md');
        // Le `.json` d'avant s'en va, une fois le `.md` ecrit et pas avant :
        // garder les deux versionnerait la meme page en double.
        await removeFile(id, ref).catch(() => undefined);
      });
      pageWrites.set(id, pending);
      return pending;
    },
    async importArchive(attempt: string, name: string, bytes: ArrayBuffer): Promise<string> {
      if (ref.kind === 'remote') {
        const query = new URLSearchParams({attempt,name});
        return (await request<{id:string}>(base + '/import/zip?' + query,{
          method:'POST',headers:{'Content-Type':'application/zip'},body:bytes,
        },true)).id;
      }
      const {prepareWorkspaceArchive} = await import('../../src/markdown/import-workspace-archive');
      const pages = await prepareWorkspaceArchive(new Uint8Array(bytes),name,attempt);
      const index = await loadIndex(ref);
      if (index.pages.some(p => p.id === attempt)) return attempt;
      const occupied = new Set([...index.pages,...index.trash ?? []].map(p => p.id));
      if (pages.some(p => occupied.has(p.id))) throw new Error('Une page de cette archive existe déjà dans cet espace.');
      for (const page of pages) {
        if (await readFile(page.id,ref) === null) await writeFile(page.id,JSON.stringify(page.document),ref);
      }
      // Publish the entire tree only after the documents exist, preserving other index edits.
      const fresh = await loadIndex(ref);
      if (fresh.pages.some(p => p.id === attempt)) return attempt;
      const metadata = pages.map(({id,parentId,document}) => ({id,parentId,title:document.title,
        ...(document.icon?.type === 'emoji' ? {icon:document.icon.value} : {})}));
      await saveIndex({...fresh,pages:[...fresh.pages,...metadata]},ref);
      return attempt;
    },
    async importMarkdown(attempt: string, name: string, source: string): Promise<string> {
      if (ref.kind === 'remote') {
        const body = JSON.stringify({attempt, name, source});
        if (new Blob([body]).size > (8 << 20)) throw new Error('Ce fichier dépasse la taille acceptée par le serveur (8 Mio).');
        try {
          return (await request<{id: string}>(`${base}/import/${/\.csv$/i.test(name) ? 'csv' : 'markdown'}`, {method: 'POST', body})).id;
        } catch (error) {
          if (error instanceof RepositoryHttpError && error.status === 403) throw new Error('Vous ne pouvez pas créer de page dans cet espace.');
          if (error instanceof RepositoryHttpError && error.status === 422) throw new Error('Ce fichier ne peut pas être importé.');
          throw error;
        }
      }
      const id = attempt;
      const index = await loadIndex(ref);
      if (index.pages.some(page => page.id === id)) return id;
      if (index.trash?.some(page => page.id === id)) throw new Error('La page importée se trouve dans la corbeille.');
      const {importWorkspaceFile} = await import('../../src/markdown/import-workspace-file');
      const document = await importWorkspaceFile(name, source);
      if (await readFile(id, ref) === null) await writeFile(id, JSON.stringify(document), ref);
      const page = {id, title: document.title, parentId: null, ...(document.icon?.type === 'emoji' ? {icon: document.icon.value} : {})};
      // Publish the index only once the document exists. A failed index write can be retried with the same id.
      await saveIndex({...index, pages: [...index.pages, page]}, ref);
      return id;
    },
    async seedPage(id: string, document: unknown): Promise<void> {
      if (ref.kind !== 'remote') throw new Error('Remote operation only');
      await request(`${base}/pages/${encodeURIComponent(id)}/seed`, {method: 'POST', body: JSON.stringify({document})});
    },
    async duplicatePage(source: string, page: {id: string; title: string; parentId: string | null}): Promise<void> {
      if (ref.kind !== 'remote') throw new Error('Remote operation only');
      await request(`${base}/pages/${encodeURIComponent(source)}/duplicate`, {method: 'POST', body: JSON.stringify(page)});
    },
    async uploadImage(dataUrl: string): Promise<string> {
      // Un espace local range l'image sur son disque et ne garde qu'un renvoi.
      // La laisser en base64 la collerait dans le JSON de la page : chaque
      // sauvegarde réécrirait les octets, et un dépôt git en garderait une
      // copie entière par commit, sans jamais pouvoir les oublier.
      if (ref.kind === 'local') {
        return await storeAsset(dataUrl, ref.id === 'default' ? undefined : ref.id, assetBridge());
      }
      const image = await request<{url: string}>(`${base}/images`, {method: 'POST', body: JSON.stringify({dataUrl})});
      return new URL(image.url, ref.server).href;
    },
    async assetUrl(url: string): Promise<string> {
      if (ref.kind === 'local') {
        return await resolveAssetReference(url, ref.id === 'default' ? undefined : ref.id, assetBridge());
      }
      if (ref.kind !== 'remote') return url;
      const asset = new URL(url, ref.server);
      if (asset.origin !== ref.server || !asset.pathname.startsWith('/files/')) return url;
      return (await request<{url: string}>(`${ref.server}/api/assets/url?url=${encodeURIComponent(asset.href)}`)).url;
    },
    async ticket(doc: string, traceparent?: string): Promise<string> {
      const headers = traceparent && ref.kind === 'remote' && new URL(ref.server).origin === location.origin ? { traceparent } : undefined;
      return (await request<{ticket: string}>(`${base}/ticket?doc=${encodeURIComponent(doc)}`, { headers })).ticket;
    },
  };
}
