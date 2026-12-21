/**
 * Ce que l'administrateur d'un espace permet à ses membres.
 *
 * Le serveur ne connaît pas la liste des capacités, et c'est voulu : elle vit
 * dans le registre du client, qui ignore de lui-même ce qu'il ne reconnaît
 * pas. Le serveur ne range donc que des paires nom/booléen, ce qui laisse
 * ajouter une capacité sans redéployer quoi que ce soit ici, et laisse un
 * serveur plus ancien qu'un client continuer de servir.
 */
export type WorkspaceCapabilities = Record<string, boolean>;

/** Ce à quoi ressemble un nom venu d'un registre, et rien d'autre. */
const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const MAX_ENTRIES = 64;

/** Les capacités reçues, ou `null` si rien de sensé n'en sort. */
export function parseWorkspaceCapabilities(input: unknown): WorkspaceCapabilities | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;

  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_ENTRIES) return null;

  const parsed: WorkspaceCapabilities = {};
  for (const [name, value] of entries) {
    if (typeof value !== 'boolean') return null;
    if (name.length > 64 || !NAME.test(name)) return null;
    parsed[name] = value;
  }
  return parsed;
}
