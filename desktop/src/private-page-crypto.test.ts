import { describe, expect, it } from 'vitest';
import { deriveKey, isSealedContent, newSalt, openPage, sealPage } from './private-page-crypto';
import { backupPageFiles } from './vault-format';

// Peu d'itérations ici : le test vérifie le format, pas le coût de dérivation.
const FAST = 1_000;
const page = {
  title: 'Santé et rendez-vous',
  blocks: [{ id: 'b1', type: 'paragraph', data: { text: [{ text: 'Cardiologue jeudi, traitement confidentiel' }] } }],
};

describe('private page encryption', () => {
  it('opens what it sealed with the same passphrase', async () => {
    const salt = newSalt();
    const key = await deriveKey('mot de passe', salt, FAST);
    const sealed = await sealPage(page, key);

    expect(await openPage(sealed, await deriveKey('mot de passe', salt, FAST))).toEqual(page);
  });

  it('leaves no word of the page in the sealed form', async () => {
    const sealed = await sealPage(page, await deriveKey('mot de passe', newSalt(), FAST));
    const text = JSON.stringify(sealed);

    for (const word of ['Santé', 'rendez-vous', 'Cardiologue', 'traitement', 'paragraph']) {
      expect(text).not.toContain(word);
    }
  });

  it('refuses a wrong passphrase', async () => {
    const salt = newSalt();
    const sealed = await sealPage(page, await deriveKey('mot de passe', salt, FAST));

    await expect(openPage(sealed, await deriveKey('autre chose', salt, FAST))).rejects.toThrow();
  });

  it('refuses a sealed page changed after sealing', async () => {
    const key = await deriveKey('mot de passe', newSalt(), FAST);
    const sealed = await sealPage(page, key);
    const flipped = sealed.ct.startsWith('A') ? `B${sealed.ct.slice(1)}` : `A${sealed.ct.slice(1)}`;

    await expect(openPage({ ...sealed, ct: flipped }, key)).rejects.toThrow();
  });

  it('seals a long page', async () => {
    const key = await deriveKey('mot de passe', newSalt(), FAST);
    const long = { title: 'Long', blocks: [{ id: 'b', type: 'paragraph', data: { text: 'x'.repeat(500_000) } }] };

    expect(await openPage(await sealPage(long, key), key)).toEqual(long);
  });

  it('seals two saves of the same page differently', async () => {
    const key = await deriveKey('mot de passe', newSalt(), FAST);

    expect((await sealPage(page, key)).ct).not.toBe((await sealPage(page, key)).ct);
  });

  it('recognises sealed content and nothing else', async () => {
    const sealed = await sealPage(page, await deriveKey('mot de passe', newSalt(), FAST));

    expect(isSealedContent({ sealed })).toBe(true);
    expect(isSealedContent({ blocks: page.blocks })).toBe(false);
    expect(isSealedContent(null)).toBe(false);
  });
});

describe('git backup of a private page', () => {
  it('writes the sealed envelope under a name that hides the title', async () => {
    const sealed = await sealPage(page, await deriveKey('mot de passe', newSalt(), FAST));
    const files = backupPageFiles([
      { id: 'a1b2c3d4-0000-4000-8000-000000000001', metadata: { title: 'Santé et rendez-vous' }, content: { sealed } },
      { id: 'e5f6a7b8-0000-4000-8000-000000000002', metadata: { title: 'Courses' }, content: { blocks: [] } },
    ]);
    const secret = files.find((file) => file.name.includes('a1b2c3d4'));

    expect(secret?.name).toMatch(/prive-a1b2c3d4/);
    expect(secret?.name).not.toMatch(/sant/i);
    for (const word of ['Santé', 'rendez-vous', 'Cardiologue']) {
      expect(secret?.text).not.toContain(word);
    }
    expect(secret?.text).toContain(sealed.ct);
    expect(files.find((file) => file.name.includes('e5f6a7b8'))?.name).toMatch(/courses/i);
  });

  it('carries the recovery key, so the backup alone can be opened with the password', async () => {
    const sealed = await sealPage(page, await deriveKey('mot de passe', newSalt(), FAST));
    const recovery = { v: 1, kdf: { alg: 'PBKDF2-SHA256', salt: 'c2Fs', iterations: 600000 }, iv: 'aXY=', ct: 'a2V5' };
    const [file] = backupPageFiles([{ id: 'a1b2c3d4', metadata: {}, content: { sealed, recovery } }]);

    expect(JSON.parse(file!.text.split('---').at(-1)!.trim())).toEqual({ sealed, recovery });
  });
});
