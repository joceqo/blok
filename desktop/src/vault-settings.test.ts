import { describe, expect, it } from 'vitest';
import { describeSync, validateRemoteUrl } from './vault-settings';

describe('validateRemoteUrl', () => {
  it('accepts what GitHub and GitLab hand out', () => {
    expect(validateRemoteUrl('https://github.com/moi/coffre.git')).toBeNull();
    expect(validateRemoteUrl('https://gitlab.com/moi/coffre.git')).toBeNull();
    expect(validateRemoteUrl('https://gitlab.nexenture.fr/moi/coffre')).toBeNull();
  });

  // Le jeton va au trousseau. Dans l'URL, il part en clair dans .git/config
  // et repart avec toute copie du dossier.
  it('refuses a token buried in the url', () => {
    expect(validateRemoteUrl('https://moi:ghp_secret@github.com/a.git')).toMatch(/jeton/i);
  });

  // ssh demanderait une cle et un agent ; le coffre s'authentifie par jeton.
  it('refuses what it cannot authenticate', () => {
    expect(validateRemoteUrl('git@github.com:moi/coffre.git')).toMatch(/https/i);
    expect(validateRemoteUrl('http://github.com/moi/coffre.git')).toMatch(/https/i);
  });

  it('refuses nothing at all', () => {
    expect(validateRemoteUrl('')).toMatch(/adresse/i);
    expect(validateRemoteUrl('   ')).toMatch(/adresse/i);
  });

  it('refuses what is not an address', () => {
    expect(validateRemoteUrl('coffre')).not.toBeNull();
  });
});

describe('describeSync', () => {
  it('says what came and what went', () => {
    expect(describeSync({ pulled: 1, pushed: 1, merged: false })).toMatch(/envoyé/i);
    expect(describeSync({ pulled: 1, pushed: 0, merged: false })).toMatch(/reçu/i);
  });

  // Une fusion merite d'etre dite : le coffre a melange deux travaux.
  it('says when two sides were merged', () => {
    expect(describeSync({ pulled: 1, pushed: 1, merged: true })).toMatch(/fusionn/i);
  });

  it('says plainly when there was nothing to do', () => {
    expect(describeSync({ pulled: 0, pushed: 0, merged: false })).toMatch(/jour/i);
  });
});
