import { describe, expect, it } from 'vitest';
import { basicAuthorization, parseGitCredentials } from './git-credentials';

describe('parseGitCredentials', () => {
  it('reads what the system helper answers', () => {
    expect(parseGitCredentials('protocol=https\nhost=github.com\nusername=joceqo\npassword=ghp_secret\n')).toEqual({
      user: 'joceqo',
      secret: 'ghp_secret',
    });
  });

  // Un jeton porte souvent des `=` de bourrage. Couper a chaque `=` rendrait un
  // secret tronque, et une authentification qui echoue sans dire pourquoi.
  it('keeps a secret that contains its own separator', () => {
    expect(parseGitCredentials('username=u\npassword=abc=def==\n')?.secret).toBe('abc=def==');
  });

  // Sans nom, GitHub accepte n'importe lequel face a un jeton. Sans secret, il
  // n'y a rien a tenter : mieux vaut l'erreur claire du push que trois reprises
  // silencieuses avec des identifiants vides.
  it('invents a username, never a secret', () => {
    expect(parseGitCredentials('password=ghp_secret\n')).toEqual({ user: 'oauth2', secret: 'ghp_secret' });
    expect(parseGitCredentials('username=joceqo\n')).toBeNull();
    expect(parseGitCredentials('username=joceqo\npassword=\n')).toBeNull();
    expect(parseGitCredentials('')).toBeNull();
  });

  // `quit=1` est la facon dont un assistant dit « je n'ai rien, n'insistez pas ».
  it('obeys a helper that bows out', () => {
    expect(parseGitCredentials('quit=1\nusername=u\npassword=p\n')).toBeNull();
  });

  it('ignores the keys it was not asked about', () => {
    const read = parseGitCredentials('capability[]=authtype\nprotocol=https\nusername=u\npassword=p\nwwwauth[]=basic\n');
    expect(read).toEqual({ user: 'u', secret: 'p' });
  });

  // Un assistant casse peut rendre n'importe quoi ; un en-tete HTTP coupe en
  // deux par un saut de ligne, c'est une requete forgee.
  it('refuses anything that would break out of a header', () => {
    expect(parseGitCredentials('username=u\npassword=p\rX: y\n')).toBeNull();
    expect(parseGitCredentials('username=u: v\npassword=p\n')).toBeNull();
  });
});

describe('basicAuthorization', () => {
  it('writes the header git sends', () => {
    expect(basicAuthorization('joceqo', 'ghp_secret')).toBe(
      'Authorization: Basic ' + Buffer.from('joceqo:ghp_secret').toString('base64'),
    );
  });

  // Un accent dans un nom d'utilisateur ne doit pas sortir en octets abimes.
  it('encodes beyond ascii', () => {
    expect(basicAuthorization('jocé', 'p')).toBe(
      'Authorization: Basic ' + Buffer.from('jocé:p', 'utf8').toString('base64'),
    );
  });
});
