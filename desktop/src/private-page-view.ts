import { shellText } from './shell-i18n';
import { createNavigationDialog } from './navigation-modal';

/** Plus court, un mot de passe ne protège pas une sauvegarde partie sur un serveur. */
export const MIN_PASSWORD_LENGTH = 12;

/**
 * L'écran d'une page privée verrouillée. Le titre n'est pas montré : il est
 * chiffré avec la page, et l'app ne le connaît pas encore.
 */
export function renderLockedPage(holder: HTMLElement, unlock: () => Promise<void>): void {
  const panel = document.createElement('section');
  const heading = document.createElement('h2');
  const text = document.createElement('p');
  const action = document.createElement('button');
  const error = document.createElement('p');
  panel.setAttribute('data-private-page-locked', '');
  heading.textContent = shellText('Page privée');
  text.textContent = shellText('Cette page est chiffrée. Elle s’ouvre avec votre empreinte, ou le mot de passe de votre Mac.');
  action.type = 'button';
  action.textContent = shellText('Déverrouiller avec Touch ID');
  error.setAttribute('role', 'alert');
  action.addEventListener('click', () => {
    action.disabled = true;
    error.textContent = '';
    unlock()
      .catch((reason: unknown) => { error.textContent = reason instanceof Error ? reason.message : String(reason); })
      .finally(() => { action.disabled = false; });
  });
  panel.append(heading, text, action, error);
  holder.replaceChildren(panel);
}

/**
 * Le mot de passe de secours. `create` : le premier, demandé deux fois.
 * `recover` : celui d'avant, pour retrouver la clé sur ce Mac. Rend null si
 * la personne ferme la fenêtre.
 */
export function askPrivatePassword(mode: 'create' | 'recover'): Promise<string | null> {
  const creating = mode === 'create';
  const dialog = createNavigationDialog(shellText(creating ? 'Mot de passe des pages privées' : 'Retrouver vos pages privées'));
  const form = document.createElement('form');
  const intro = document.createElement('p');
  const error = document.createElement('p');
  const submit = document.createElement('button');
  const cancel = document.createElement('button');
  const input = (label: string): HTMLInputElement => {
    const field = document.createElement('input');
    field.type = 'password';
    field.autocomplete = creating ? 'new-password' : 'current-password';
    field.setAttribute('aria-label', label);
    return field;
  };
  const password = input(shellText('Mot de passe de secours'));
  const confirm = creating ? input(shellText('Confirmer le mot de passe')) : null;
  intro.textContent = shellText(creating
    ? 'Il sert si vous changez de Mac ou restaurez une sauvegarde. Perdu, il ne se récupère pas : vos pages privées seraient perdues avec lui.'
    : 'Ce Mac n’a pas encore la clé de vos pages privées. Entrez le mot de passe de secours choisi à leur création.');
  error.setAttribute('role', 'alert');
  submit.type = 'submit';
  submit.textContent = shellText(creating ? 'Créer' : 'Déverrouiller');
  cancel.type = 'button';
  cancel.textContent = shellText('Annuler');
  form.append(intro, password, ...(confirm ? [confirm] : []), error, cancel, submit);
  dialog.surface.append(form);

  return new Promise((resolve) => {
    let answered = false;
    const finish = (value: string | null): void => {
      if (answered) return;
      answered = true;
      resolve(value);
      dialog.close();
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (creating && password.value.length < MIN_PASSWORD_LENGTH) {
        error.textContent = shellText('Au moins {v0} caractères.', { v0: MIN_PASSWORD_LENGTH });
        return;
      }
      if (confirm && confirm.value !== password.value) {
        error.textContent = shellText('Les deux mots de passe sont différents.');
        return;
      }
      if (!password.value) return;
      finish(password.value);
    });
    cancel.addEventListener('click', () => finish(null));
    dialog.open(password, () => finish(null));
  });
}
