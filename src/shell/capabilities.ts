/**
 * Ce qu'une installation de Blok peut ne pas avoir.
 *
 * Trois couches se rabotent l'une l'autre, de la plus large à la plus étroite :
 * le build décide ce qui est compilé dans le binaire, l'administrateur d'un
 * espace ce qui est permis à ses membres, et la personne qui s'en sert ce
 * qu'elle veut voir. Chacune ne peut que retirer. Une couche basse ne rouvre
 * jamais ce qu'une couche haute a fermé : sans cela, un réglage proposerait une
 * fonctionnalité absente du binaire, ou rendrait à quelqu'un un droit que son
 * administrateur venait de lui retirer.
 */
export const capabilityLabels = {
  calendar: {
    label: 'Calendrier',
    help: 'Les agendas, les événements et les invitations.',
  },
  quiz: {
    label: 'Quiz',
    help: 'Les blocs de questions et leurs réponses.',
  },
  mindmap: {
    label: 'Cartes mentales',
    help: 'L’aperçu en carte mentale d’un bloc de code.',
  },
  'local-workspace': {
    label: 'Espaces locaux',
    help: 'Travailler dans un espace rangé sur cet appareil, sans serveur.',
  },
  'git-vault': {
    label: 'Historique git',
    help: 'Versionner un espace local dans un dépôt git.',
  },
  'private-pages': {
    label: 'Pages privées',
    help: 'Chiffrer une page dans l’app, l’ouvrir avec Touch ID ou un mot de passe.',
  },
  'private-pages-agent': {
    label: 'Demandes des agents sur les pages privées',
    help: 'Un agent peut demander à ouvrir une page privée ou à en rendre une privée. Vous approuvez avec Touch ID, ou vous refusez.',
  },
  'day-pages': {
    label: 'Pages du jour',
    help: 'Un @date ouvre sa journée : les pages créées, modifiées ou qui citent ce jour.',
  },
} as const;

export type Capability = keyof typeof capabilityLabels;

export const capabilities = Object.keys(capabilityLabels) as readonly Capability[];

/**
 * Ce qu'une capacité exige pour avoir un sens. Un historique git sans espace
 * local ne versionnerait rien : il ne s'affiche pas.
 */
export const capabilityRequires: Partial<Record<Capability, readonly Capability[]>> = {
  'git-vault': ['local-workspace'],
  // Sans pages privées, un agent n'a rien à demander.
  'private-pages-agent': ['private-pages'],
};

/**
 * Celles dont le câblage est posé.
 *
 * Les autres sont déclarées parce que le registre dit où l'on va, mais rien ne
 * les lit encore : leur montrer un interrupteur promettrait ce qu'aucun clic
 * ne tiendrait. Une capacité rejoint cette liste le jour où la couper change
 * quelque chose, pas avant.
 */
export const wiredCapabilities: readonly Capability[] = ['quiz', 'calendar', 'mindmap', 'local-workspace', 'git-vault', 'private-pages', 'private-pages-agent', 'day-pages'];

/**
 * Celles qu'une personne regle elle-meme, dans ses preferences.
 *
 * Les autres se decident au build et nulle part ailleurs : qu'une
 * installation ait des espaces locaux tient au DMG qu'on a construit, pas a
 * une case a cocher — l'offrir laisserait croire qu'on peut se retirer un
 * mode de travail, ou se le rendre, d'un clic.
 */
export const userCapabilities: readonly Capability[] = ['calendar', 'quiz', 'mindmap', 'git-vault', 'private-pages', 'private-pages-agent', 'day-pages'];

/** L'avis d'une couche. Une capacité absente n'a pas d'avis, donc reste permise. */
export type CapabilityLayer = Partial<Record<Capability, boolean>>;

export type CapabilityLayers = {
  build?: CapabilityLayer;
  /** Ce que l'administrateur de cet espace permet à ses membres. */
  workspace?: CapabilityLayer;
  user?: CapabilityLayer;
};

export type CapabilityState = Record<Capability, boolean>;

export function resolveCapabilities(layers: CapabilityLayers): CapabilityState {
  const permitted = (name: Capability): boolean =>
    layers.build?.[name] !== false && layers.workspace?.[name] !== false && layers.user?.[name] !== false;

  const state = {} as CapabilityState;
  // `trail` ne sert qu'à rester fini si un cycle était introduit : la loi
  // d'architecture en interdit un, ce garde-fou le rend inoffensif en attendant.
  const active = (name: Capability, trail: Set<Capability>): boolean => {
    if (name in state) return state[name];
    if (trail.has(name)) return false;
    trail.add(name);
    const value = permitted(name) && (capabilityRequires[name] ?? []).every((need) => active(need, trail));
    trail.delete(name);
    state[name] = value;
    return value;
  };

  for (const name of capabilities) active(name, new Set());
  return state;
}

/**
 * La couche d'une liste de noms à retirer, telle qu'un script de build la
 * donne : `calendar,quiz`. Elle ne sait qu'éteindre — une liste ne rallume
 * rien, et un nom inconnu est ignoré plutôt que de faire échouer un build sur
 * une capacité disparue du registre.
 */
export function layerWithout(list: string | undefined): CapabilityLayer {
  const off: CapabilityLayer = {};
  for (const entry of (list ?? '').split(',')) {
    const name = entry.trim();
    if (capabilities.includes(name as Capability)) off[name as Capability] = false;
  }
  return off;
}

function storedLayer(raw: string | null): CapabilityLayer {
  const data: unknown = JSON.parse(raw ?? '{}');
  const chosen: CapabilityLayer = {};
  if (!data || typeof data !== 'object') return chosen;
  const record = data as Record<string, unknown>;
  for (const name of capabilities) {
    const value = record[name];
    if (typeof value === 'boolean') chosen[name] = value;
  }
  return chosen;
}

/**
 * La couche personnelle, retenue par espace. Les couches au-dessus sont fixées
 * à la création : elles ne changent pas pendant qu'une fenêtre est ouverte.
 */
export function createCapabilityPreferences(
  preferenceKey: string | undefined,
  layers: Pick<CapabilityLayers, 'build' | 'workspace'>,
) {
  const key = preferenceKey ? 'blok:capabilities:' + preferenceKey : undefined;
  const listeners = new Set<() => void>();

  function read(): CapabilityLayer {
    if (!key) return {};
    try {
      return storedLayer(localStorage.getItem(key));
    } catch {
      // Un stockage illisible ou fermé laisse l'app utilisable, avec ses défauts.
      return {};
    }
  }

  const chosen = read();
  // Un objet plutôt que deux `let` : le snapshot doit garder son identité entre
  // deux changements, sinon useSyncExternalStore rend en boucle.
  const current = { user: chosen, snapshot: resolveCapabilities({ ...layers, user: chosen }) };

  return {
    /**
     * Ce qui reste réglable : les couches au-dessus, sans le choix personnel.
     * Une capacité fausse ici n'a pas d'interrupteur à montrer, puisque rien
     * de ce que la personne pourrait cocher ne la rallumerait.
     */
    ceiling: resolveCapabilities(layers),
    getSnapshot: () => current.snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(name: Capability, wanted: boolean) {
      current.user = { ...read(), [name]: wanted };
      current.snapshot = resolveCapabilities({ ...layers, user: current.user });
      if (key) {
        try { localStorage.setItem(key, JSON.stringify(current.user)); } catch { /* Ce choix vaut pour cette session. */ }
      }
      listeners.forEach((listener) => listener());
    },
  };
}

export type CapabilityPreferences = ReturnType<typeof createCapabilityPreferences>;
