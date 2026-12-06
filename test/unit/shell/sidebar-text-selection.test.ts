import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../src/shell/sidebar.css'), 'utf8');

/**
 * The declarations of the first rule whose selector list contains `selector`.
 * @param selector - the selector to look for, written as it is in the sheet
 */
function rule(selector: string): string {
  const escaped = selector.replace(/[[\]().*+?^$|\\{}]/g, '\\$&');
  const match = new RegExp(`(?:^|[}\\n])\\s*${escaped}[^{}]*\\{([^}]*)\\}`).exec(css);

  return match?.[1] ?? '';
}

/**
 * Dragging a selection across the page must not carry the rail's page titles
 * off with the document's text. A sidebar is chrome, not content: Notion, Linear
 * and Finder all refuse the selection there, and the host that embeds this rail
 * has no way to opt in after the fact.
 */
describe('selecting text past the sidebar', () => {
  it('refuses the selection on the rail', () => {
    expect(rule('[data-blok-sidebar]')).toMatch(/user-select:\s*none/);
  });

  // Search and inline rename are real fields: a user edits the text in them,
  // which means selecting inside them, so the rail's refusal must stop there.
  it('gives it back to the fields the rail owns', () => {
    const fields = rule('[data-blok-sidebar] :is(input, textarea, [contenteditable="true"])');

    expect(fields).toMatch(/user-select:\s*text/);
  });
});
