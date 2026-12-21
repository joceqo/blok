import './private-page-view.css';
import './navigation-dialogs.css';
import './components/shell/shell-ui.css';
import { styleTextField } from './components/dom';
import { shellText } from './shell-i18n';
import { createNavigationDialog } from './navigation-modal';

/** Plus court, un mot de passe ne protège pas une sauvegarde partie sur un serveur. */
export const MIN_PASSWORD_LENGTH = 12;

/**
 * L'écran d'une page privée verrouillée : son titre, qui reste en clair comme dans la
 * barre latérale, et de quoi la déverrouiller. Seul le contenu est chiffré.
 */
export function renderLockedPage(holder: HTMLElement, unlock: () => Promise<void>, title?: string): void {
  const panel = document.createElement('section');
  const heading = document.createElement('h2');
  const text = document.createElement('p');
  const action = document.createElement('button');
  const error = document.createElement('p');
  panel.setAttribute('data-private-page-locked', '');
  heading.textContent = title || shellText('Page privée');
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

type Protection = { kind: 'local' } | { kind: 'password'; password: string };

/** Le choix local n'est disponible qu'à la création. Fermer annule toujours. */
export function askPrivatePassword(mode: 'create' | 'recover'): Promise<Protection | null> {
  const creating = mode === 'create';
  const title = creating ? shellText('Protéger mes pages privées') : shellText('Retrouver vos pages privées');
  const dialog = createNavigationDialog(title);
  dialog.surface.setAttribute('data-private-protection', '');
  const form = document.createElement('form');
  const heading = document.createElement('h2');
  heading.textContent = title;
  const intro = document.createElement('p');
  intro.textContent = creating
    ? shellText('Sur ce Mac, ouvrez vos pages avec Touch ID ou le mot de passe de votre session.')
    : shellText('Ce Mac n’a pas encore la clé de vos pages privées. Entrez le mot de passe de secours choisi à leur création.');
  form.append(heading, intro);

  const backup = document.createElement('input');
  backup.type = 'checkbox';
  const warning = document.createElement('p');
  if (creating) {
    const option = document.createElement('label');
    option.append(backup, shellText('Ajouter un mot de passe de secours'));
    form.append(option, warning);
  }

  const fields = document.createElement('div');
  const input = (label: string): HTMLInputElement => {
    const row = document.createElement('label');
    const field = styleTextField(document.createElement('input'));
    field.type = 'password';
    field.autocomplete = creating ? 'new-password' : 'current-password';
    field.setAttribute('aria-label', label);
    row.append(label, field);
    fields.append(row);
    return field;
  };
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  const password = input(shellText('Mot de passe de secours'));
  const confirm = creating ? input(shellText('Confirmer le mot de passe')) : null;
  if (creating) {
    const hint = document.createElement('p');
    hint.textContent = shellText('Au moins {v0} caractères.', { v0: MIN_PASSWORD_LENGTH });
    fields.append(hint);
  }
  const actions = document.createElement('footer');
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.setAttribute('data-blok-button', 'primary');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = shellText('Annuler');
  cancel.setAttribute('data-blok-button', 'ghost');
  actions.append(cancel, submit);
  form.append(fields, error, actions);
  dialog.surface.append(form);

  const update = (): void => {
    error.textContent = '';
    if (creating) {
      warning.textContent = backup.checked
        ? shellText('Gardez ce mot de passe en lieu sûr. Il permet de retrouver vos pages sur un autre Mac.')
        : shellText('Sans secours, si vous perdez le trousseau de ce Mac, vos pages resteront illisibles, même avec une sauvegarde.');
    }
    if (creating && !backup.checked) {
      fields.remove();
      password.value = '';
      if (confirm) confirm.value = '';
      submit.textContent = shellText('Continuer avec Touch ID');
    } else {
      error.before(fields);
      submit.textContent = creating ? shellText('Créer') : shellText('Déverrouiller');
    }
  };
  update();
  backup.addEventListener('change', () => {
    update();
    if (backup.checked) password.focus();
  });

  return new Promise((resolve) => {
    let answered = false;
    const finish = (value: Protection | null): void => {
      if (answered) return;
      answered = true;
      password.value = '';
      if (confirm) confirm.value = '';
      resolve(value);
      dialog.close();
    };
    fields.addEventListener('input', () => { error.textContent = ''; });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (creating && !backup.checked) return finish({ kind: 'local' });
      if (creating && password.value.length < MIN_PASSWORD_LENGTH) {
        error.textContent = shellText('Au moins {v0} caractères.', { v0: MIN_PASSWORD_LENGTH });
        password.focus();
        return;
      }
      if (confirm && confirm.value !== password.value) {
        error.textContent = shellText('Les deux mots de passe sont différents.');
        confirm.focus();
        return;
      }
      if (!password.value) return password.focus();
      finish({ kind: 'password', password: password.value });
    });
    cancel.addEventListener('click', () => finish(null));
    dialog.open(creating ? backup : password, () => finish(null));
  });
}

/** Rendre le texte invisible avant le premier await, sans démonter l'éditeur qui enregistre. */
export function concealPrivatePage(canvas: HTMLElement, retry: () => void): (failed: boolean) => void {
  canvas.querySelector('[data-private-saving]')?.remove();
  for (const child of Array.from(canvas.children)) {
    if (!(child instanceof HTMLElement)) continue;
    child.inert = true;
    child.style.setProperty('display', 'none', 'important');
  }
  window.getSelection()?.removeAllRanges();
  const panel = document.createElement('section');
  panel.setAttribute('data-private-page-locked', '');
  panel.setAttribute('data-private-saving', '');
  const status = document.createElement('p');
  status.setAttribute('role','status');
  status.textContent = shellText('Verrouillage en cours…');
  panel.append(status);
  canvas.append(panel);
  canvas.scrollTop = 0;
  return failed => {
    if (!failed) { panel.remove(); return; }
    status.textContent = shellText('Le texte est masqué. Enregistrez les modifications avant de verrouiller.');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = shellText('Réessayer');
    button.addEventListener('click', retry, {once:true});
    panel.append(button);
    button.focus();
  };
}
