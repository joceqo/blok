import { describe, expect, it } from 'vitest';
import themePreview, { contrast, readTokens } from './theme-preview';

describe('the bundled theme preview', () => {
  it('is built only from what any extension may use', () => {
    const contribution = themePreview();

    // The whole point: nothing here reaches into the core. If this entry can
    // be produced from the published surface, so can anyone else's.
    expect(Object.keys(contribution)).toEqual(['slots']);
    expect(contribution.slots?.['shell.headerActions']?.[0].id).toBe('theme-preview');
  });

  it('measures ink against the surface it sits on', () => {
    // Black on white is the textbook maximum; the body-text floor is 4.5.
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#999999', '#ffffff')).toBeLessThan(4.5);
  });

  it('says nothing rather than guessing when a value is not a colour', () => {
    expect(contrast('var(--something)', '#ffffff')).toBeUndefined();
    expect(contrast('#fff', '#000000')).toBeCloseTo(21, 1);
  });

  it('reads what the page actually resolved, not what a theme asked for', () => {
    const host = document.createElement('div');

    host.style.setProperty('--blok-text-primary', '#222222');
    document.body.append(host);

    const read = readTokens(host, ['--blok-text-primary', '--blok-does-not-exist']);

    expect(read['--blok-text-primary']).toBe('#222222');
    expect(read['--blok-does-not-exist']).toBe('');
    host.remove();
  });

  it('opens a panel that only reads, never writes', () => {
    const entry = themePreview().slots!['shell.headerActions']![0];
    const button = entry.render();

    document.body.append(button);
    button.click();

    const panel = document.querySelector('[data-blok-theme-preview]');

    expect(panel).toBeTruthy();
    expect(panel?.querySelectorAll('input, [contenteditable]')).toHaveLength(0);
    button.click();
    expect(document.querySelector('[data-blok-theme-preview]')).toBeNull();
    button.remove();
  });
});
