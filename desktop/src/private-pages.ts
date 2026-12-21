import { KDF_ITERATIONS, openPage, sealPage, type PlainPage, type SealedPage } from './private-page-crypto';
import { exportKey, importKey, newWorkspaceKey, unwrapWithPassword, wrapWithPassword, type WrappedKey } from './private-page-keys';
import { openFile, sealFile } from './private-page-files';
import { pageIndex } from '../../src/view/page-index';
import type { LooseOutputData } from '../../types';

/**
 * Les pages vers lesquelles une page privée pointe (mentions et blocs de lien), déclarées en clair
 * à côté de l'enveloppe, comme le titre et l'icône : les rétroliens marchent page verrouillée.
 * Seulement le bloc et la page visée, jamais le texte autour.
 */
export function declaredLinks(page: PlainPage): { block: string; target: string }[] {
  const seen = new Set<string>();
  return pageIndex({ blocks: page.blocks } as LooseOutputData).references.flatMap(({ pageId, sourceBlockId }) => {
    const key = sourceBlockId + '\n' + pageId;
    if (!sourceBlockId || !pageId || seen.has(key)) return [];
    seen.add(key);
    return [{ block: sourceBlockId, target: pageId }];
  });
}

/** Marque l'adresse d'un fichier chiffré : l'app le déchiffre avant de l'afficher ou de l'enregistrer. */
export const SEALED_FILE_MARK = '#blok-sealed';

/** Ce que l'app demande au Mac (trousseau, Touch ID) et au serveur de l'espace. */
export interface PrivatePagesDeps {
  invoke(command: 'private_key_store' | 'private_key_unlock' | 'private_key_forget', args: Record<string, unknown>): Promise<unknown>;
  /** `path` part de l'espace : `/pages/<id>/sealed`. Rend le JSON de la réponse, ou null. Un Blob part tel quel. */
  request(method: 'GET' | 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown): Promise<unknown>;
  iterations?: number;
}

interface StoredPrivatePage {
  sealed: SealedPage;
  recovery?: WrappedKey;
}

export type UnlockResult = 'unlocked' | 'missing-key';

const REASON = 'déverrouiller vos pages privées';

/**
 * Les pages privées d'un espace, vues de l'app. La clé n'existe en clair qu'ici,
 * en mémoire, entre un déverrouillage et le verrouillage suivant.
 */
export class PrivatePages {
  private key: CryptoKey | null = null;
  private recovery: WrappedKey | null = null;
  // Déchiffrer pour un agent ne doit jamais révéler le texte dans la fenêtre.
  private readonly writes = new Map<string,Promise<void>>();
  private readonly visible = new Set<string>();
  private epoch = 0;
  private readonly open_ = new Set<string>();
  private readonly share: boolean;

  constructor(private readonly workspace: string, private readonly deps: PrivatePagesDeps, options: { shareWithAssistant?: boolean } = {}) {
    this.share = options.shareWithAssistant ?? true;
  }

  reveal(pageId: string): void {
    this.requireKey();
    this.visible.add(pageId);
  }

  isVisible(pageId: string): boolean {
    return this.isUnlocked() && this.visible.has(pageId);
  }

  isUnlocked(): boolean {
    return this.key !== null;
  }

  /** Touch ID. `missing-key` : ce Mac n'a pas encore la clé (premier usage ou nouveau Mac). */
  async unlock(): Promise<UnlockResult> {
    const epoch = this.epoch;
    const raw = await this.deps.invoke('private_key_unlock', { workspace: this.workspace, reason: REASON });
    if (typeof raw !== 'string') return 'missing-key';
    const key = await importKey(raw);
    this.checkEpoch(epoch);
    this.key = key;
    return 'unlocked';
  }

  /** Une ancienne page peut être dépourvue de secours même si une autre en porte un. */
  async recoveryPageId(ids: string[]): Promise<string | null> {
    for (const id of ids) {
      if ((await this.fetch(id)).recovery) return id;
    }
    return null;
  }

  /** Une clé dans le trousseau. Seul un choix explicite crée une copie de secours. */
  async setup(password: string | null): Promise<void> {
    const key = await newWorkspaceKey();
    const recovery = password === null ? null : await wrapWithPassword(key, password, this.deps.iterations ?? KDF_ITERATIONS);
    await this.deps.invoke('private_key_store', { workspace: this.workspace, key: await exportKey(key) });
    this.recovery = recovery;
    this.key = key;
  }

  /** Nouveau Mac : la clé de secours portée par une page privée, ouverte par le mot de passe. */
  async recover(password: string, pageId: string): Promise<void> {
    const stored = await this.fetch(pageId);
    if (!stored.recovery) throw new Error('Cette page ne porte pas de clé de secours.');
    const key = await unwrapWithPassword(stored.recovery, password);
    await openPage(stored.sealed, key);
    await this.deps.invoke('private_key_store', { workspace: this.workspace, key: await exportKey(key) });
    this.key = key;
    this.recovery = stored.recovery;
  }

  async makePrivate(pageId: string, page: PlainPage): Promise<void> {
    await this.write(pageId, page);
  }

  async open(pageId: string): Promise<PlainPage> {
    const epoch = this.epoch;
    const key = this.requireKey();
    const stored = await this.fetch(pageId);
    this.recovery ??= stored.recovery ?? null;
    const page = await openPage(stored.sealed, key);
    this.checkEpoch(epoch);
    this.open_.add(pageId);
    if (this.share) await this.publish(pageId, page, epoch);
    return page;
  }

  /** Chaque enregistrement rechiffre la page entière. */
  async save(pageId: string, page: PlainPage, publish = true): Promise<void> {
    const epoch = this.epoch;
    const previous = this.writes.get(pageId);
    // L’enregistrement lancé au verrouillage doit rester le dernier, même
    // si un enregistrement automatique est encore en cours.
    const save = async (): Promise<void> => {
      if (previous) await previous.catch(() => undefined);
      this.checkEpoch(epoch);
      await this.write(pageId, page);
      if (publish && this.share && this.open_.has(pageId)) await this.publish(pageId, page, epoch);
    };
    const pending = save();
    this.writes.set(pageId, pending);
    try { await pending; }
    finally { if (this.writes.get(pageId) === pending) this.writes.delete(pageId); }
  }

  /** Ajoute des blocs à la fin, puis rechiffre. `current` : l'état de l'éditeur, s'il tient la page. */
  async append(pageId: string, blocks: PlainPage['blocks'], current?: PlainPage): Promise<void> {
    const page = current ?? await this.open(pageId);
    this.open_.add(pageId);
    await this.save(pageId, { title: page.title, blocks: [...page.blocks, ...blocks] });
  }

  /**
   * Joint un fichier à la fin de la page : chiffré avec la clé avant l'envoi, le serveur
   * n'en garde que des octets opaques. Rend l'id de la carte de fichier ajoutée.
   */
  async attach(pageId: string, file: Blob, fileName: string, current?: PlainPage): Promise<{ block: string; url: string }> {
    const sealed = await sealFile(file, this.requireKey());
    const stored = await this.deps.request('POST', `/pages/${pageId}/files`, sealed) as { url?: unknown } | null;
    if (typeof stored?.url !== 'string') throw new Error('Le fichier n’a pas pu être envoyé.');
    const url = stored.url + SEALED_FILE_MARK;
    const block = 'file-' + crypto.randomUUID();
    await this.append(pageId, [{ id: block, type: 'file', data: { url, fileName, mimeType: file.type || 'application/octet-stream', size: file.size } }], current);
    return { block, url };
  }

  /** Déchiffre un fichier joint à une page privée, avec son type d'origine. */
  async openFile(sealed: Blob): Promise<Blob> {
    return openFile(sealed, this.requireKey());
  }

  /** Le titre, si la clé est là. Ne partage rien avec l'assistant. */
  async titleOf(pageId: string): Promise<string | null> {
    if (!this.key) return null;
    return (await openPage((await this.fetch(pageId)).sealed, this.key)).title;
  }

  async lock(): Promise<void> {
    this.epoch++;
    this.visible.clear();
    this.key = null;
    const pages = [...this.open_];
    this.open_.clear();
    if (this.share) await Promise.all(pages.map((id) => this.deps.request('DELETE', `/pages/${id}/unlocked`)));
  }

  private checkEpoch(epoch: number): void {
    if (epoch !== this.epoch) throw new Error('Pages privées verrouillées.');
  }

  private async publish(pageId: string, page: PlainPage, epoch: number): Promise<void> {
    this.checkEpoch(epoch);
    await this.deps.request('PUT', `/pages/${pageId}/unlocked`, page);
    if (epoch !== this.epoch) {
      await this.deps.request('DELETE', `/pages/${pageId}/unlocked`);
      this.checkEpoch(epoch);
    }
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new Error('Pages privées verrouillées.');
    return this.key;
  }

  private async write(pageId: string, page: PlainPage): Promise<void> {
    const sealed = await sealPage(page, this.requireKey());
    const links = declaredLinks(page);
    await this.deps.request('PUT', `/pages/${pageId}/sealed`, this.recovery ? { sealed, recovery: this.recovery, links } : { sealed, links });
  }

  private async fetch(pageId: string): Promise<StoredPrivatePage> {
    const stored = (await this.deps.request('GET', `/pages/${pageId}/sealed`)) as StoredPrivatePage | null;
    if (!stored?.sealed) throw new Error("Cette page n'est pas privée.");
    return stored;
  }
}
