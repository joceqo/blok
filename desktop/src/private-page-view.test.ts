import { afterEach, describe, expect, it, vi } from 'vitest';
import { askPrivatePassword, renderLockedPage } from './private-page-view';

afterEach(() => { document.body.replaceChildren(); });

const button = (root: ParentNode, name: RegExp) =>
  [...root.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''))!;

describe('locked private page', () => {
  it('says the page is private and unlocks on demand', async () => {
    const holder = document.createElement('div');
    const unlock = vi.fn().mockResolvedValue(undefined);
    renderLockedPage(holder, unlock);

    expect(holder.textContent).toMatch(/Page privée/);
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

  it('asks twice for a new password and refuses a mismatch', async () => {
    const answer = askPrivatePassword('create');
    type(field(/^Mot de passe de secours$/), 'correct horse battery');
    type(field(/Confirmer/), 'autre chose');
    button(document, /Créer/).click();

    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/différents/);
    type(field(/Confirmer/), 'correct horse battery');
    button(document, /Créer/).click();
    expect(await answer).toBe('correct horse battery');
  });

  it('refuses a password too short to protect anything', () => {
    void askPrivatePassword('create');
    type(field(/^Mot de passe de secours$/), 'court');
    type(field(/Confirmer/), 'court');
    button(document, /Créer/).click();

    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/12 caractères/);
  });

  it('asks once to recover, and answers null when dismissed', async () => {
    const answer = askPrivatePassword('recover');
    expect(field(/Confirmer/)).toBeUndefined();
    button(document, /Annuler/).click();

    expect(await answer).toBeNull();
  });
});
