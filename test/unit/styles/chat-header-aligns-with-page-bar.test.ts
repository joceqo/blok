import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/*
 * jsdom resolves no var() and loads no stylesheet from an import, so this reads
 * the source, like assistant-bar-css.test.ts.
 */
const read = (path: string) => readFileSync(resolve(__dirname, '../../../', path), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const SHELL_CSS = read('desktop/src/shell.css');
const AGENT_CSS = read('src/shell/agent-assistant.css');

/** The declared value of `property` in the first rule whose selector matches. */
const declared = (css: string, selector: RegExp, property: string): string | undefined => {
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, head]) => selector.test(head));
  return rule?.[2].match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`))?.[1].trim();
};

describe('the chat header and the page bar', () => {
  it('stand the same height, so one line crosses the window', () => {
    // Side by side, the two bars share the top of the window and their bottom
    // borders read as one rule. Twelve pixels apart, the seam is visible and
    // the window looks assembled from two apps.
    const page = declared(SHELL_CSS, /\[data-desktop-page-toolbar\]/, 'height');
    const chat = declared(AGENT_CSS, /\[data-blok-agent-mode="side"\] \[data-blok-agent-header\]/, 'min-height');

    expect(chat).toBe(page);
    expect(page).toBe('44px');
  });

  it('keeps the floating panel on that same height', () => {
    // The floating header already stood at 44px: the side mode was the outlier.
    expect(declared(AGENT_CSS, /\[data-blok-agent-mode="floating"\] \[data-blok-agent-header\]/, 'min-height'))
      .toBe('44px');
  });
});
