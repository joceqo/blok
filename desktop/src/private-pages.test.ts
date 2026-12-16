import { beforeEach, describe, expect, it } from 'vitest';
import { PrivatePages, type PrivatePagesDeps } from './private-pages';

const FAST = 1_000;
const page = { title: 'Santé', blocks: [{ id: 'b', type: 'paragraph', data: { text: 'Cardiologue jeudi' } }] };

/** Un trousseau, Touch ID et le serveur, en mémoire. */
function fakeMac(approve = () => true) {
  const keychain = new Map<string, string>();
  const stored = new Map<string, unknown>();
  const unlocked = new Map<string, unknown>();
  const calls: string[] = [];
  const files: Blob[] = [];
  const deps: PrivatePagesDeps = {
    iterations: FAST,
    async invoke(command, args) {
      const workspace = String(args.workspace);
      if (command === 'private_key_store') { keychain.set(workspace, String(args.key)); return null; }
      if (command === 'private_key_forget') { keychain.delete(workspace); return null; }
      if (command === 'private_key_unlock') {
        if (!approve()) throw new Error('Déverrouillage annulé.');
        return keychain.get(workspace) ?? null;
      }
      throw new Error('unknown command ' + command);
    },
    async request(method, path, body) {
      calls.push(`${method} ${path}`);
      const id = path.split('/')[2]!;
      if (path.endsWith('/sealed') && method === 'PUT') { stored.set(id, body); unlocked.delete(id); return null; }
      if (path.endsWith('/sealed') && method === 'GET') return stored.get(id) ?? null;
      if (path.endsWith('/unlocked') && method === 'PUT') { unlocked.set(id, body); return null; }
      if (path.endsWith('/unlocked') && method === 'DELETE') { unlocked.delete(id); return null; }
      if (path.endsWith('/files') && method === 'POST') { files.push(body as Blob); return { url: '/files/' + 'a'.repeat(32) + '.bin' }; }
      throw new Error('unknown route ' + path);
    },
  };
  return { deps, keychain, stored, unlocked, calls, files };
}

describe('private pages in the app', () => {
  let mac: ReturnType<typeof fakeMac>;
  beforeEach(() => { mac = fakeMac(); });

  it('uses the keychain alone across restarts without a recovery secret', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p', page);
    expect(Object.keys(mac.stored.get('p')!)).not.toContain('recovery');
    await pages.lock();
    const restarted = new PrivatePages('w', mac.deps);
    expect(await restarted.unlock()).toBe('unlocked');
    expect(await restarted.open('p')).toEqual(page);
    mac.keychain.clear();
    const other = new PrivatePages('w', mac.deps);
    expect(await other.recoveryPageId(['p'])).toBeNull();
    expect(other.isUnlocked()).toBe(false);
  });

  it('finds an existing backup even if the first page lacks one', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('secours');
    await pages.makePrivate('a', page);
    await pages.makePrivate('b', page);
    Reflect.deleteProperty(mac.stored.get('a') as object, 'recovery');
    expect(await pages.recoveryPageId(['a', 'b'])).toBe('b');
  });

  it('can protect a backup with a password and keep the key behind Touch ID', async () => {
    const pages = new PrivatePages('w', mac.deps);

    expect(await pages.unlock()).toBe('missing-key');
    await pages.setup('secours');
    expect(mac.keychain.has('w')).toBe(true);

    const again = new PrivatePages('w', mac.deps);
    expect(await again.unlock()).toBe('unlocked');
  });

  it('sends only ciphertext, with the recovery key beside it', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('secours');
    await pages.makePrivate('p', page);

    const sent = JSON.stringify(mac.stored.get('p'));
    expect(sent).not.toMatch(/Santé|Cardiologue/);
    expect(mac.stored.get('p')).toHaveProperty('recovery');
  });

  it('opens a private page and lets the assistant read it while it is open', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('secours');
    await pages.makePrivate('p', page);

    expect(await pages.open('p')).toEqual(page);
    expect(mac.unlocked.get('p')).toEqual(page);
  });

  it('keeps the assistant out when asked', async () => {
    const pages = new PrivatePages('w', mac.deps, { shareWithAssistant: false });
    await pages.setup('secours');
    await pages.makePrivate('p', page);
    await pages.open('p');

    expect(mac.unlocked.has('p')).toBe(false);
  });

  it('saves an edit sealed again, and the assistant keeps reading the new text', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('secours');
    await pages.makePrivate('p', page);
    await pages.open('p');
    const edited = { ...page, title: 'Santé 2027' };

    await pages.save('p', edited);

    expect(JSON.stringify(mac.stored.get('p'))).not.toContain('2027');
    expect(mac.unlocked.get('p')).toEqual(edited);
  });

  it('attaches a file encrypted with the page key, as a file card at the end of the page', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p', page);
    const csv = new Blob(['date,montant\n2026-01-05,957.58\n'], { type: 'text/csv' });

    const attached = await pages.attach('p', csv, '2026-01.csv');

    expect(mac.calls).toContain('POST /pages/p/files');
    const sent = new TextDecoder().decode(await mac.files[0]!.arrayBuffer());
    expect(sent).not.toMatch(/957\.58|text\/csv/);
    const card = (await pages.open('p')).blocks.at(-1)!;
    expect(card).toMatchObject({ id: attached.block, type: 'file',
      data: { url: '/files/' + 'a'.repeat(32) + '.bin#blok-sealed', fileName: '2026-01.csv', mimeType: 'text/csv', size: csv.size } });

    const opened = await pages.openFile(mac.files[0]!);
    expect(opened.type).toBe('text/csv');
    expect(await opened.text()).toMatch(/957\.58/);
  });

  it('attaches nothing once locked', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p', page);
    await pages.lock();

    await expect(pages.attach('p', new Blob(['x']), 'x.txt')).rejects.toThrow(/verrouillées/);
    expect(mac.files).toEqual([]);
  });

  it('declares which pages it links to beside the envelope, never the text around them', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p', { title: 'Moi', blocks: [
      { id: 'm1', type: 'paragraph', data: { text: [{ text: 'Mon ' }, { embed: { page: { id: 'budget' } } }, { text: ' secret' }] } },
      { id: 'm2', type: 'page-link', data: { pageId: 'journal' } },
      { id: 'm3', type: 'paragraph', data: { text: 'rien' } },
    ] });

    const sent = mac.stored.get('p') as { links?: unknown };
    expect(sent.links).toEqual([{ block: 'm1', target: 'budget' }, { block: 'm2', target: 'journal' }]);
    expect(JSON.stringify(sent.links)).not.toMatch(/secret|Mon/);

    await pages.save('p', { title: 'Moi', blocks: [] });
    expect((mac.stored.get('p') as { links?: unknown }).links).toEqual([]);
  });

  it('forgets the key and closes every open page on lock', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('secours');
    await pages.makePrivate('p', page);
    await pages.open('p');

    await pages.lock();

    expect(pages.isUnlocked()).toBe(false);
    expect(mac.unlocked.has('p')).toBe(false);
    await expect(pages.open('p')).rejects.toThrow(/verrouill/);
  });

  it('recovers the key on a new Mac with the password alone', async () => {
    const first = new PrivatePages('w', mac.deps);
    await first.setup('secours');
    await first.makePrivate('p', page);
    mac.keychain.clear();

    const fresh = new PrivatePages('w', mac.deps);
    expect(await fresh.unlock()).toBe('missing-key');
    await fresh.recover('secours', 'p');

    expect(await fresh.open('p')).toEqual(page);
    expect(mac.keychain.has('w')).toBe(true);
  });

  it('refuses a wrong recovery password and stores nothing', async () => {
    const first = new PrivatePages('w', mac.deps);
    await first.setup('secours');
    await first.makePrivate('p', page);
    mac.keychain.clear();

    await expect(new PrivatePages('w', mac.deps).recover('faux', 'p')).rejects.toThrow();
    expect(mac.keychain.has('w')).toBe(false);
  });

  it('stays locked when Touch ID is refused', async () => {
    const pages = new PrivatePages('w', mac.deps);
    await pages.setup('secours');
    const refused = fakeMac(() => false);
    refused.keychain.set('w', mac.keychain.get('w')!);

    const other = new PrivatePages('w', refused.deps);
    await expect(other.unlock()).rejects.toThrow(/annulé/);
    expect(other.isUnlocked()).toBe(false);
  });
});

describe('verrou explicite sur le Mac', () => {
  it('révoque la lecture et sépare chaque affichage des accès demandés par un agent', async () => {
    const mac = fakeMac();
    const pages = new PrivatePages('w',mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p',page);
    pages.reveal('p');
    expect(pages.isVisible('p')).toBe(true);
    expect(pages.isVisible('autre')).toBe(false);
    await pages.open('p');
    await pages.lock();
    expect(pages.isVisible('p')).toBe(false);
    expect(mac.unlocked.size).toBe(0);
    expect(() => pages.reveal('p')).toThrow();
    await pages.unlock();
    await pages.open('p');
    expect(pages.isVisible('p')).toBe(false);
    pages.reveal('p');
    expect(pages.isVisible('p')).toBe(true);
  });

  it('sauvegarde la toute dernière frappe après une sauvegarde automatique', async () => {
    const mac = fakeMac();
    const pages = new PrivatePages('w',mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p',page);
    await pages.open('p');
    const automatic = pages.save('p',{...page,title:'avant'});
    const last = pages.save('p',{...page,title:'après'},false);
    await Promise.all([automatic,last]);
    await pages.lock();
    expect(mac.unlocked.size).toBe(0);
    await pages.unlock();
    expect((await pages.open('p')).title).toBe('après');
  });

  it('ne rouvre pas la page si Touch ID finit après le verrouillage', async () => {
    const mac = fakeMac();
    const pages = new PrivatePages('w',mac.deps);
    await pages.setup(null);
    const pending = pages.unlock();
    await pages.lock();
    await expect(pending).rejects.toThrow(/verrouill/);
    expect(pages.isUnlocked()).toBe(false);
  });

  it('ne repartage pas une lecture en cours après le verrouillage', async () => {
    const mac = fakeMac();
    const pages = new PrivatePages('w',mac.deps);
    await pages.setup(null);
    await pages.makePrivate('p',page);
    const opening = pages.open('p');
    await pages.lock();
    await expect(opening).rejects.toThrow(/verrouill/);
    expect(mac.unlocked.size).toBe(0);
  });
});
