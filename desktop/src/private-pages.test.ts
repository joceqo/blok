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
      throw new Error('unknown route ' + path);
    },
  };
  return { deps, keychain, stored, unlocked, calls };
}

describe('private pages in the app', () => {
  let mac: ReturnType<typeof fakeMac>;
  beforeEach(() => { mac = fakeMac(); });

  it('asks for a password the first time, then keeps the key behind Touch ID', async () => {
    const pages = new PrivatePages('w', mac.deps);

    expect(await pages.unlock()).toBe('needs-password');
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
    expect(await fresh.unlock()).toBe('needs-password');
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
