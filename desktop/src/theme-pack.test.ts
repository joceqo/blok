import { beforeEach, describe, expect, it } from 'vitest';
import { applyThemePack, readThemePack, saveThemePack, type ThemePack } from './theme-pack';

const pack: ThemePack = {
  name: 'Sable',
  editor: { '--blok-popover-bg': { light: '#fff', dark: '#1f1f1f' } },
  shell: { '--desktop-canvas': { light: '#faf8f4', dark: '#1a1916' } },
};

describe('a theme pack', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  it('paints the shell too, so the theme does not stop at the editor’s edge', () => {
    const root = document.documentElement;

    applyThemePack(root, pack, 'light');
    expect(root.style.getPropertyValue('--desktop-canvas')).toBe('#faf8f4');

    applyThemePack(root, pack, 'dark');
    expect(root.style.getPropertyValue('--desktop-canvas')).toBe('#1a1916');
  });

  it('refuses a shell token that is not the shell’s, and one that could fetch', () => {
    const root = document.documentElement;

    applyThemePack(root, {
      ...pack,
      shell: {
        '--blok-popover-bg': '#000',
        '--desktop-ink': 'url(https://tracker.test/p.png)',
        '--desktop-border': '#ddd',
      },
    }, 'light');

    expect(root.style.getPropertyValue('--blok-popover-bg')).toBe('');
    expect(root.style.getPropertyValue('--desktop-ink')).toBe('');
    expect(root.style.getPropertyValue('--desktop-border')).toBe('#ddd');
  });

  it('is there again after a reload, and clearing it puts the shell back', () => {
    const root = document.documentElement;

    saveThemePack(pack);
    expect(readThemePack()?.name).toBe('Sable');

    applyThemePack(root, pack, 'light');
    applyThemePack(root, undefined, 'light');
    expect(root.style.getPropertyValue('--desktop-canvas')).toBe('');
  });

  it('reads nothing rather than throwing when the store holds rubbish', () => {
    localStorage.setItem('blok:desktop:theme-pack', '{pas du json');
    expect(readThemePack()).toBeUndefined();
  });
});

describe('the theme follows every way the mode can change', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-blok-theme');
  });

  it('is painted wherever the appearance lands, not only on first boot', async () => {
    const { applyAppearance } = await import('./settings');
    const root = document.documentElement;

    saveThemePack(pack);
    // applyAppearance is the one place the resolved mode arrives — from boot,
    // from the settings panel, and from the system preference changing. The
    // pack has to be painted there or a mode flip leaves the shell behind.
    applyAppearance(root, 'dark');
    expect(root.style.getPropertyValue('--desktop-canvas')).toBe('#1a1916');

    applyAppearance(root, 'light');
    expect(root.style.getPropertyValue('--desktop-canvas')).toBe('#faf8f4');
  });
});
