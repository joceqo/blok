import { describe, expect, it } from 'vitest';
import { createVaultCommitter } from './vault';

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

function committer(over: Partial<Parameters<typeof createVaultCommitter>[0]> = {}) {
  const commits: string[] = [];
  const deps = {
    enabled: () => true,
    commit: (message: string) => { commits.push(message); return Promise.resolve('abc'); },
    delay: 0,
    ...over,
  };
  return { commits, vault: createVaultCommitter(deps) };
}

describe('createVaultCommitter', () => {
  it('records a change once the writing has settled', async () => {
    const { commits, vault } = committer();
    vault.touch();
    await vault.flush();
    expect(commits).toHaveLength(1);
  });

  // Blok sauvegarde a chaque pause de frappe. Un commit par sauvegarde
  // donnerait un historique que personne ne peut lire.
  it('folds a burst of writes into one commit', async () => {
    const { commits, vault } = committer();
    vault.touch(); vault.touch(); vault.touch();
    await vault.flush();
    expect(commits).toHaveLength(1);
  });

  // Une capacite coupee ne doit rien ecrire du tout : pas de depot, pas de
  // commit, rien qui laisse croire qu'un historique existe.
  it('does nothing at all when the vault is off', async () => {
    const { commits, vault } = committer({ enabled: () => false });
    vault.touch();
    await vault.flush();
    expect(commits).toEqual([]);
  });

  // Couper l'historique pendant qu'un commit attend doit l'annuler : sinon le
  // reglage ecrirait encore dans le depot apres avoir dit qu'il n'ecrit plus.
  it('drops a pending commit when the vault is switched off meanwhile', async () => {
    const commits: string[] = [];
    const on = { value: true };
    const vault = createVaultCommitter({
      enabled: () => on.value,
      commit: (message) => { commits.push(message); return Promise.resolve('abc'); },
      delay: 0,
    });
    vault.touch();
    on.value = false;
    await vault.flush();
    expect(commits).toEqual([]);
  });

  it('asks again after the previous commit landed', async () => {
    const { commits, vault } = committer();
    vault.touch();
    await vault.flush();
    vault.touch();
    await vault.flush();
    expect(commits).toHaveLength(2);
  });

  it('says nothing when nothing was touched', async () => {
    const { commits, vault } = committer();
    await vault.flush();
    expect(commits).toEqual([]);
  });

  // Un depot injoignable ne doit pas empecher d'ecrire dans ses pages.
  it('survives a commit that fails', async () => {
    const { vault } = committer({ commit: () => Promise.reject(new Error('pas de depot')) });
    vault.touch();
    await expect(vault.flush()).resolves.toBeUndefined();
  });

  it('dates what it records, so a history can be read', async () => {
    const { commits, vault } = committer();
    vault.touch();
    await vault.flush();
    expect(commits[0]).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  // Fermer l'espace ne doit pas laisser la derniere frappe hors du depot.
  it('commits what is pending when asked to close', async () => {
    const { commits, vault } = committer({ delay: 60_000 });
    vault.touch();
    await vault.flush();
    expect(commits).toHaveLength(1);
  });

  it('never runs two commits at once', async () => {
    let running = 0; let overlapped = false;
    const { vault } = committer({
      commit: async () => { running += 1; if (running > 1) overlapped = true; await nextTick(); running -= 1; return 'x'; },
    });
    vault.touch();
    const first = vault.flush();
    vault.touch();
    await Promise.all([first, vault.flush()]);
    expect(overlapped).toBe(false);
  });
});


describe('syncing with a remote', () => {
  // Enregistrer puis envoyer : un commit qui reste sur cette machine ne
  // protege de rien si le disque tombe.
  it('sends after it has recorded', async () => {
    const order: string[] = [];
    const vault = createVaultCommitter({
      enabled: () => true,
      delay: 0,
      commit: () => { order.push('commit'); return Promise.resolve('abc'); },
      sync: () => { order.push('sync'); return Promise.resolve(); },
    });
    vault.touch();
    await vault.flush();
    expect(order).toEqual(['commit', 'sync']);
  });

  // Sans rien de neuf, il n'y a rien a envoyer : parler au reseau pour rien
  // reveille un depot distant a chaque ouverture.
  it('says nothing to the remote when nothing was recorded', async () => {
    let asked = 0;
    const vault = createVaultCommitter({
      enabled: () => true,
      delay: 0,
      commit: () => Promise.resolve(null),
      sync: () => { asked += 1; return Promise.resolve(); },
    });
    vault.touch();
    await vault.flush();
    expect(asked).toBe(0);
  });

  // Un reseau coupe, un jeton perime : la page est ecrite et enregistree, et
  // c'est ce qui compte. L'envoi se retentera au prochain calme.
  it('keeps the commit when the remote cannot be reached', async () => {
    const commits: string[] = [];
    const vault = createVaultCommitter({
      enabled: () => true,
      delay: 0,
      commit: (message) => { commits.push(message); return Promise.resolve('abc'); },
      sync: () => Promise.reject(new Error('pas de reseau')),
    });
    vault.touch();
    await expect(vault.flush()).resolves.toBeUndefined();
    expect(commits).toHaveLength(1);
  });

  it('works without a remote at all', async () => {
    const { commits, vault } = committer();
    vault.touch();
    await vault.flush();
    expect(commits).toHaveLength(1);
  });
});
