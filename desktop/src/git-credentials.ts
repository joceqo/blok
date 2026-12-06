/**
 * Les identifiants git que cette machine connait deja.
 *
 * Une sauvegarde qui part toute seule ne peut demander a personne de taper un
 * jeton. Plutot que d'en exiger un, on demande au git du systeme ce qu'il a
 * pour cet hote — `git credential fill`, qui interroge l'assistant configure :
 * trousseau macOS, gestionnaire Windows, `gh`. C'est ce que fait Tolaria, et
 * c'est pour cela qu'elle ne demande jamais de jeton.
 *
 * Le git embarque de Blok, lui, ne sait pas le faire : il n'emporte pas
 * `git-credential-osxkeychain`, l'assistant que la configuration de la machine
 * designe. D'ou ce detour par le git du systeme, dont la reponse repart en
 * en-tete explicite — le reste de l'isolement ne bouge pas.
 */

export interface GitCredentials {
  user: string;
  secret: string;
}

/**
 * Ce qu'un assistant a repondu, ou `null` s'il n'a rien d'utilisable.
 *
 * Sans nom, GitHub accepte n'importe lequel face a un jeton. Sans secret, il
 * n'y a rien a tenter : mieux vaut l'erreur claire du push que des reprises
 * silencieuses avec des identifiants vides.
 */
export function parseGitCredentials(answer: string): GitCredentials | null {
  const fields = new Map<string, string>();
  for (const line of answer.split('\n')) {
    const at = line.indexOf('=');
    if (at < 1) continue;
    fields.set(line.slice(0, at), line.slice(at + 1));
  }
  // `quit=1` est la facon dont un assistant dit « je n'ai rien, n'insistez pas ».
  if (fields.get('quit') === '1') return null;

  const secret = fields.get('password') ?? '';
  const user = fields.get('username') || 'oauth2';
  if (!secret) return null;
  // Ces deux valeurs finissent dans un en-tete HTTP. Un saut de ligne ou un
  // deux-points venu d'un assistant casse y forgerait une seconde en-tete.
  if (/[\r\n:]/.test(user) || /[\r\n]/.test(secret)) return null;
  return { user, secret };
}

/** L'en-tete que git envoie. Le secret n'apparait nulle part ailleurs. */
export function basicAuthorization(user: string, secret: string): string {
  return 'Authorization: Basic ' + Buffer.from(`${user}:${secret}`, 'utf8').toString('base64');
}
