import { describe, expect, it } from 'vitest';
import { portableValue, restoredValue } from '../runtime/backup/references';
describe('portable workspace references', () => {
  it('keeps text and external URLs, remaps page links and removes local media tickets', () => {
    const name = 'a'.repeat(32) + '.png',
      origin = 'http://127.0.0.1:1111';
    const before = {
      text: 'page-1',
      pageId: 'page-1',
      url: origin + '/files/' + name + '?ticket=secret',
      href: 'https://example.org/page-1',
    };
    const portable = portableValue(before, origin, new Set([name]));
    expect(JSON.stringify(portable)).not.toContain('secret');
    expect(
      restoredValue(
        portable,
        new Map([['page-1', 'page-2']]),
        new Map([[name, 'b.png']]),
        'w',
        'w2',
        'http://127.0.0.1:2222',
      ),
    ).toEqual({ ...before, pageId: 'page-2', url: 'http://127.0.0.1:2222/files/b.png' });
  });
});

import { vi } from 'vitest';
import { mountWorkspaceBackup, savedBackupDestination } from './workspace-backup';
import type { RemoteWorkspace } from './workspace-registry';
const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('./native-runtime', () => ({ nativeBridge: () => bridge, deviceWorkspaces: vi.fn() }));
it('flushes the active space, offers three destinations and reports a completed folder backup', async () => {
  const ref = {
    kind: 'remote',
    embedded: true,
    device: true,
    id: 'space',
    name: 'Atelier',
  } as RemoteWorkspace;
  const flush = vi.fn().mockResolvedValue(undefined);
  bridge.invoke.mockResolvedValue({ location: '/Volumes/Backup/Atelier' });
  const panel = mountWorkspaceBackup(document.body, ref, flush);
  const form = document.querySelector<HTMLFormElement>('.workspace-backup-form')!;
  const destination = form.querySelector<HTMLButtonElement>('[data-backup-destination]')!;
  destination.click();
  expect([...document.querySelectorAll<HTMLElement>('[data-desktop-choice-popover] [role=menuitemradio]')].map(o => o.dataset.blokItemName)).toEqual([
    'folder',
    'git',
    's3',
  ]);
  document.querySelector<HTMLElement>('[data-blok-item-name=folder]')!.click();
  form.requestSubmit();
  await vi.waitFor(() => expect(form.textContent).toContain('/Volumes/Backup/Atelier'));
  expect(flush).toHaveBeenCalledOnce();
  expect(bridge.invoke).toHaveBeenCalledWith('embedded_workspace_backup', {
    options: expect.objectContaining({ kind: 'folder', action: 'save', workspace: 'space' }),
  });
  panel.destroy();
  form.remove();
});

describe('automatic git backup', () => {
  const ref = { kind: 'remote', embedded: true, device: true, id: 'space', name: 'Atelier' } as RemoteWorkspace;

  const openGitForm = () => {
    const form = document.querySelector<HTMLFormElement>('.workspace-backup-form')!;
    form.querySelector<HTMLButtonElement>('[data-backup-destination]')!.click();
    document.querySelector<HTMLElement>('[data-blok-item-name=git]')!.click();
    return form;
  };

  it('offers the switch for a git repository only', () => {
    const panel = mountWorkspaceBackup(document.body, ref, vi.fn());
    const form = document.querySelector<HTMLFormElement>('.workspace-backup-form')!;
    const auto = form.querySelector<HTMLElement>('[data-backup-auto]')!.closest('label')!;
    expect(auto.hidden).toBe(true);
    openGitForm();
    expect(auto.hidden).toBe(false);
    panel.destroy();
    form.remove();
  });

  // Le formulaire n'a jamais garde de jeton : il se retape a chaque fois. Une
  // sauvegarde qui part toute seule n'a personne pour le taper, donc l'allumer
  // range le jeton au trousseau — et nulle part ailleurs.
  it('puts the token in the keychain, never in the stored preference', async () => {
    localStorage.clear();
    bridge.invoke.mockResolvedValue(undefined);
    const panel = mountWorkspaceBackup(document.body, ref, vi.fn());
    const form = openGitForm();
    form.querySelector<HTMLInputElement>('[name=url]')!.value = 'https://github.com/joceqo/blok-vault.git';
    form.querySelector<HTMLInputElement>('[name=user]')!.value = 'joceqo';
    form.querySelector<HTMLInputElement>('[name=token]')!.value = 'ghp_secret';
    form.querySelector<HTMLInputElement>('[data-backup-auto]')!.checked = true;
    [...form.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Enregistrer la destination')!.click();

    await vi.waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith('backup_set_token', { workspace: 'space', token: 'ghp_secret' }),
    );
    const stored = localStorage.getItem('blok:desktop:backup-destination:space')!;
    expect(stored).not.toContain('ghp_secret');
    expect(JSON.parse(stored)).toMatchObject({ kind: 'git', auto: true });
    panel.destroy();
    form.remove();
  });

  // Eteindre l'interrupteur efface le jeton : le laisser trainer au trousseau
  // d'une sauvegarde qui ne part plus n'a aucune raison d'etre.
  it('clears the token when the switch goes off', async () => {
    localStorage.clear();
    bridge.invoke.mockResolvedValue(undefined);
    const panel = mountWorkspaceBackup(document.body, ref, vi.fn());
    const form = openGitForm();
    form.querySelector<HTMLInputElement>('[name=url]')!.value = 'https://github.com/joceqo/blok-vault.git';
    form.querySelector<HTMLInputElement>('[data-backup-auto]')!.checked = false;
    [...form.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Enregistrer la destination')!.click();

    await vi.waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith('backup_set_token', { workspace: 'space', token: '' }),
    );
    panel.destroy();
    form.remove();
  });
});

describe('savedBackupDestination', () => {
  it('reads back only an automatic git destination', () => {
    localStorage.clear();
    expect(savedBackupDestination('space')).toBeNull();
    localStorage.setItem('blok:desktop:backup-destination:space', JSON.stringify({ kind: 'folder' }));
    expect(savedBackupDestination('space')).toBeNull();
    localStorage.setItem('blok:desktop:backup-destination:space', JSON.stringify({ kind: 'git', url: 'https://x.test/r.git' }));
    expect(savedBackupDestination('space')).toBeNull();
    localStorage.setItem('blok:desktop:backup-destination:space', JSON.stringify({ kind: 'git', url: 'https://x.test/r.git', auto: true }));
    expect(savedBackupDestination('space')).toMatchObject({ kind: 'git', url: 'https://x.test/r.git' });
  });

  it('survives a preference nothing can read', () => {
    localStorage.setItem('blok:desktop:backup-destination:space', '{{{');
    expect(savedBackupDestination('space')).toBeNull();
  });
});
