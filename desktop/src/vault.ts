/**
 * L'historique d'un espace local, tenu a jour pendant qu'on ecrit.
 *
 * Blok sauvegarde a chaque pause de frappe. Un commit par sauvegarde donnerait
 * un depot ou chaque phrase est une revision : illisible, et sans valeur pour
 * qui cherche ce qui a change hier. Les ecritures sont donc regroupees, et
 * l'espace ne commite qu'une fois retombe le calme — ou a sa fermeture, pour
 * que la derniere frappe ne reste pas dehors.
 */
export interface VaultCommitterDeps {
  /** Si la capacite est coupee, rien n'est ecrit : ni depot, ni commit. */
  enabled(): boolean;
  commit(message: string): Promise<string | null>;
  /** Absent sans depot distant : il n'y a personne a qui envoyer. */
  sync?(): Promise<void>;
  /** Le calme a attendre avant d'enregistrer. */
  delay: number;
  now?: () => Date;
}

export function createVaultCommitter(deps: VaultCommitterDeps) {
  const state = {
    pending: false,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    running: Promise.resolve(),
  };

  const message = (): string => {
    const at = (deps.now ?? (() => new Date()))();
    const pad = (value: number) => String(value).padStart(2, '0');
    const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
    return `Modifications du ${day} à ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  };

  async function run(): Promise<void> {
    if (!state.pending || !deps.enabled()) { state.pending = false; return; }
    state.pending = false;
    try {
      // Rien d'enregistre, rien a envoyer : parler au distant pour rien le
      // reveillerait a chaque ouverture.
      const recorded = await deps.commit(message());
      if (recorded === null || !deps.sync) return;
      await deps.sync();
    } catch {
      // Un depot injoignable, un jeton perime : la page est ecrite et
      // enregistree, et c'est ce qui compte. L'envoi se retentera.
    }
  }

  return {
    /** Une page vient d'etre ecrite. */
    touch(): void {
      if (!deps.enabled()) return;
      state.pending = true;
      if (state.timer !== undefined) clearTimeout(state.timer);
      state.timer = setTimeout(() => { void this.flush(); }, deps.delay);
    },
    /** Enregistre ce qui attend, sans attendre le calme. */
    flush(): Promise<void> {
      if (state.timer !== undefined) { clearTimeout(state.timer); state.timer = undefined; }
      // Les commits se suivent au lieu de se chevaucher : deux `git commit`
      // en meme temps sur un depot se marchent dessus.
      state.running = state.running.then(run, run);
      return state.running;
    },
  };
}

export type VaultCommitter = ReturnType<typeof createVaultCommitter>;
