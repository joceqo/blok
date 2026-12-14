import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Selecting a long passage, or asking the webview for a plain select-all,
 * used to carry the app's own furniture off with the document: the page
 * toolbar's title and "Partager", the tab strip, the rail's page list. Chrome
 * is not content — a reader selects the document, never the frame around it.
 */
describe('selecting text past the app chrome', () => {
  const css = readFileSync(join(process.cwd(), 'src/shell.css'), 'utf8');

  /**
   * The declarations of the first rule whose selector list contains `selector`.
   * @param selector - the selector to look for, written as it is in the sheet
   */
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[[\]().*+?^$|\\{}]/g, '\\$&');

    return new RegExp(`(?:^|[}\\n])\\s*${escaped}[^{}]*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  };

  it.each([
    ['[data-desktop-page-toolbar]'],
    ['[data-desktop-tabstrip]'],
  ])('refuses the selection on %s', (selector) => {
    expect(rule(selector)).toMatch(/user-select:\s*none/);
  });

  // The toolbar holds the page title, which is renamed in place.
  it('gives it back to the fields the chrome owns', () => {
    const fields = rule('[data-desktop-page-toolbar] :is(input, textarea, [contenteditable="true"])');

    expect(fields).toMatch(/user-select:\s*text/);
  });
});
