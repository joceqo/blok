import { afterEach, describe, expect, it, vi } from 'vitest';
import { askPrivatePassword, concealPrivatePage, renderLockedPage } from './private-page-view';

afterEach(() => { document.body.replaceChildren(); });

const button = (root: ParentNode, name: RegExp) =>
  [...root.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''))!;

describe('locked private page', () => {
  it('says the page is private and unlocks on demand', async () => {
    const holder = document.createElement('div');
    const unlock = vi.fn().mockResolvedValue(undefined);
    renderLockedPage(holder, unlock, 'Budget');

    expect(holder.querySelector('h2')?.textContent).toBe('Budget');
    expect(holder.textContent).toMatch(/chiffrée/);
    button(holder, /Touch ID/).click();
    expect(unlock).toHaveBeenCalledOnce();
  });

  it('shows why an unlock failed and lets the user try again', async () => {
    const holder = document.createElement('div');
    const unlock = vi.fn().mockRejectedValueOnce(new Error('Déverrouillage annulé.')).mockResolvedValue(undefined);
    renderLockedPage(holder, unlock);

    button(holder, /Touch ID/).click();
    await vi.waitFor(() => expect(holder.querySelector('[role="alert"]')?.textContent).toMatch(/annulé/));
    expect(button(holder, /Touch ID/).disabled).toBe(false);
  });
});

describe('private pages password', () => {
  const field = (label: RegExp) =>
    [...document.querySelectorAll('input')].find((input) => label.test(input.getAttribute('aria-label') ?? ''))!;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('offers local protection without typing a password and explains key loss', async () => {
    const answer = askPrivatePassword('create');
    expect(document.querySelector('h2')?.textContent).toMatch(/pages privées/);
    expect(document.querySelector('input[type=password]')).toBeNull();
    expect(document.body.textContent).toContain('trousseau');
    button(document, /Touch ID/).click();
    expect(await answer).toEqual({ kind: 'local' });
  });

  it('does not silently opt into local storage on close', async () => {
    const answer = askPrivatePassword('create');
    document.querySelector<HTMLButtonElement>('[data-navigation-close]')!.click();
    expect(await answer).toBeNull();
  });

  it('asks twice for a new password and refuses a mismatch', async () => {
    const answer = askPrivatePassword('create');
    document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    expect(document.querySelectorAll('label input[type=password]')).toHaveLength(2);
    type(field(/^Mot de passe de secours$/), 'correct horse battery');
    type(field(/Confirmer/), 'autre chose');
    button(document, /Créer/).click();

    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/différents/);
    type(field(/Confirmer/), 'correct horse battery');
    button(document, /Créer/).click();
    expect(await answer).toEqual({ kind: 'password', password: 'correct horse battery' });
  });

  it('refuses a password too short to protect anything', () => {
    void askPrivatePassword('create');
    document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    type(field(/^Mot de passe de secours$/), 'court');
    type(field(/Confirmer/), 'court');
    button(document, /Créer/).click();

    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/12 caractères/);
  });

  it('asks once to recover, and answers null when dismissed', async () => {
    const answer = askPrivatePassword('recover');
    expect(document.querySelector('input[type=checkbox]')).toBeNull();
    expect(field(/Confirmer/)).toBeUndefined();
    button(document, /Annuler/).click();

    expect(await answer).toBeNull();
  });
});

describe('masquage immédiat', () => {
  it('masque la page et la barre avant la sauvegarde et ne révèle rien en cas d’erreur', () => {
    const canvas = document.createElement('div');
    canvas.innerHTML = '<header>Titre</header><article>Texte</article>';
    document.body.append(canvas);
    const retry = vi.fn();
    const finish = concealPrivatePage(canvas,retry);
    const article = canvas.querySelector('article')!;
    expect(article.inert).toBe(true);
    expect(article.style.display).toBe('none');
    expect(canvas.querySelector('header')!.style.display).toBe('none');
    expect(article.isConnected).toBe(true);
    finish(true);
    expect(article.style.display).toBe('none');
    button(canvas,/Réessayer/).click();
    expect(retry).toHaveBeenCalledOnce();
    const done = concealPrivatePage(canvas,retry);
    done(false);
    expect(canvas.querySelector('[data-private-saving]')).toBeNull();
  });
});
