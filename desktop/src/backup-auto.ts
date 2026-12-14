/**
 * La sauvegarde git d'un espace, tenue a jour pendant qu'on ecrit.
 *
 * Un espace servi par la base embarquee n'a pas de fichiers : le coffre git,
 * qui commite ce qu'il voit sur le disque, ne peut rien pour lui. Sa seule
 * route vers git est la sauvegarde — qui, elle, attendait un clic. Le travail
 * d'une journee ne partait donc que si quelqu'un y pensait.
 *
 * Ce module lui donne le meme rythme qu'au coffre : on regroupe les frappes,
 * et on ne sauvegarde qu'une fois le calme retombe. Une sauvegarde lit toute
 * la base et pousse un commit ; une par frappe donnerait un depot ou chaque
 * phrase est une revision, et une machine qui parle a GitHub sans arret.
 */
import { createVaultCommitter } from './vault';

export interface AutoBackupDeps {
  /** Sans destination git ni interrupteur, rien ne part. */
  enabled(): boolean;
  /** Sauvegarde maintenant. Une erreur ici vaut reprise. */
  save(): Promise<void>;
  /** Le calme a attendre avant de sauvegarder. */
  delay: number;
  /** L'attente avant de retenter, quand personne ne tape plus. */
  retryDelay: number;
  maxRetries: number;
  /**
   * Le plus longtemps qu'une modification peut attendre, calme ou pas.
   *
   * Le minuteur repart a zero a chaque frappe : sans plafond, quelqu'un qui
   * ecrit trois heures sans jamais s'arreter deux minutes n'a rien dans git
   * depuis trois heures — et c'est trois heures que son Mac emporte en
   * mourant. Absent, l'attente n'a pas de fin.
   */
  maxWait?: number;
}

export function createAutoBackup(deps: AutoBackupDeps) {
  let attempts = 0;
  /** Quand remonte la plus ancienne modification pas encore sauvegardee. */
  let waitingSince: number | null = null;

  const committer = createVaultCommitter({
    enabled: deps.enabled,
    delay: deps.delay,
    async commit() {
      // Le plafond se compte depuis la plus ancienne frappe pas encore
      // sauvegardee, et non depuis le debut des temps : sinon la rafale
      // suivante partirait aussitot.
      waitingSince = null;
      try {
        await deps.save();
        attempts = 0;
      } catch {
        // `capture` refuse de lire tant qu'une page se synchronise, et un
        // depot peut etre injoignable une minute. Sans reprise, quelqu'un qui
        // pose son clavier juste apres cette erreur ne serait jamais
        // sauvegarde : plus aucune frappe ne relancerait quoi que ce soit.
        // Avec un budget, pour qu'un depot durablement mort ne fasse pas
        // boucler la machine.
        if (attempts < deps.maxRetries) {
          attempts += 1;
          setTimeout(() => committer.touch(), deps.retryDelay);
        }
      }
      // Rien a envoyer ensuite : la sauvegarde pousse elle-meme.
      return null;
    },
  });

  return {
    /** Quelque chose vient d'etre modifie. */
    touch(): void {
      if (!deps.enabled()) return;
      // Du travail neuf merite un budget neuf, meme apres un echec.
      attempts = 0;
      const now = Date.now();
      waitingSince ??= now;
      if (deps.maxWait !== undefined && now - waitingSince >= deps.maxWait) {
        void committer.flush();
        return;
      }
      committer.touch();
    },
    /** Sauvegarde ce qui attend, sans attendre le calme. */
    flush(): Promise<void> {
      return committer.flush();
    },
  };
}

export type AutoBackup = ReturnType<typeof createAutoBackup>;
