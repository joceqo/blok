import { KDF_ITERATIONS, openPage, sealPage, type PlainPage, type SealedPage } from './private-page-crypto';
import { exportKey, importKey, newWorkspaceKey, unwrapWithPassword, wrapWithPassword, type WrappedKey } from './private-page-keys';

/** Ce que l'app demande au Mac (trousseau, Touch ID) et au serveur de l'espace. */
export interface PrivatePagesDeps {
  invoke(command: 'private_key_store' | 'private_key_unlock' | 'private_key_forget', args: Record<string, unknown>): Promise<unknown>;
  /** `path` part de l'espace : `/pages/<id>/sealed`. Rend le JSON de la réponse, ou null. */
  request(method: 'GET' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown>;
  iterations?: number;
}

interface StoredPrivatePage {
  sealed: SealedPage;
  recovery?: WrappedKey;
}

export type UnlockResult = 'unlocked' | 'needs-password';

const REASON = 'déverrouiller vos pages privées';

/**
 * Les pages privées d'un espace, vues de l'app. La clé n'existe en clair qu'ici,
 * en mémoire, entre un déverrouillage et le verrouillage suivant.
 */
export class PrivatePages {
  private key: CryptoKey | null = null;
  private recovery: WrappedKey | null = null;
  private readonly open_ = new Set<string>();
  private readonly share: boolean;

  constructor(private readonly workspace: string, private readonly deps: PrivatePagesDeps, options: { shareWithAssistant?: boolean } = {}) {
    this.share = options.shareWithAssistant ?? true;
  }

  isUnlocked(): boolean {
    return this.key !== null;
  }

  /** Touch ID. `needs-password` : ce Mac n'a pas encore la clé (premier usage ou nouveau Mac). */
  async unlock(): Promise<UnlockResult> {
    const raw = await this.deps.invoke('private_key_unlock', { workspace: this.workspace, reason: REASON });
    if (typeof raw !== 'string') return 'needs-password';
    this.key = await importKey(raw);
    return 'unlocked';
  }

  /** Première fois : une clé neuve, au trousseau, et sa copie chiffrée par le mot de passe. */
  async setup(password: string): Promise<void> {
    const key = await newWorkspaceKey();
    this.recovery = await wrapWithPassword(key, password, this.deps.iterations ?? KDF_ITERATIONS);
    await this.deps.invoke('private_key_store', { workspace: this.workspace, key: await exportKey(key) });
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
    const key = this.requireKey();
    const stored = await this.fetch(pageId);
    this.recovery ??= stored.recovery ?? null;
    const page = await openPage(stored.sealed, key);
    this.open_.add(pageId);
    if (this.share) await this.deps.request('PUT', `/pages/${pageId}/unlocked`, page);
    return page;
  }

  /** Chaque enregistrement rechiffre la page entière. */
  async save(pageId: string, page: PlainPage): Promise<void> {
    await this.write(pageId, page);
    if (this.share && this.open_.has(pageId)) await this.deps.request('PUT', `/pages/${pageId}/unlocked`, page);
  }

  /** Ajoute des blocs à la fin, puis rechiffre. `current` : l'état de l'éditeur, s'il tient la page. */
  async append(pageId: string, blocks: PlainPage['blocks'], current?: PlainPage): Promise<void> {
    const page = current ?? await this.open(pageId);
    this.open_.add(pageId);
    await this.save(pageId, { title: page.title, blocks: [...page.blocks, ...blocks] });
  }

  /** Le titre, si la clé est là. Ne partage rien avec l'assistant. */
  async titleOf(pageId: string): Promise<string | null> {
    if (!this.key) return null;
    return (await openPage((await this.fetch(pageId)).sealed, this.key)).title;
  }

  async lock(): Promise<void> {
    this.key = null;
    const pages = [...this.open_];
    this.open_.clear();
    await Promise.all(pages.map((id) => this.deps.request('DELETE', `/pages/${id}/unlocked`)));
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new Error('Pages privées verrouillées.');
    return this.key;
  }

  private async write(pageId: string, page: PlainPage): Promise<void> {
    const sealed = await sealPage(page, this.requireKey());
    await this.deps.request('PUT', `/pages/${pageId}/sealed`, this.recovery ? { sealed, recovery: this.recovery } : { sealed });
  }

  private async fetch(pageId: string): Promise<StoredPrivatePage> {
    const stored = (await this.deps.request('GET', `/pages/${pageId}/sealed`)) as StoredPrivatePage | null;
    if (!stored?.sealed) throw new Error("Cette page n'est pas privée.");
    return stored;
  }
}
