import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

/**
 * `:empty` inside `:has()` is forbidden in Blok's stylesheets.
 *
 * `:empty` flips on every text mutation, and `:has()` makes that flip invalidate
 * the subject's siblings — so one such rule puts the whole document on Chrome's
 * sibling-invalidation path for every single character typed, anywhere.
 *
 * Measured in Chrome on a real page (21 blocks), one keystroke:
 *
 *   with `.blok-image-uploading__sep:has(+ .blok-image-uploading__size:empty)`  12.6 ms
 *   with that one rule neutralised                                               0.5 ms
 *
 * 26x, from a rule that hides a separator next to an empty file-size label. It
 * cost that on every page, because the rule does not have to MATCH anything to
 * cost: it only has to exist in a stylesheet the document loaded.
 *
 * Plain `:has()` is fine and stays allowed — it was measured at no cost here.
 * What is banned is pairing it with a state that text editing changes.
 *
 * The cure is always the same: the code that writes the text knows whether it is
 * empty, so let it say so with an attribute (see `uploading-state.ts`).
 */

const STYLES = join(process.cwd(), 'src', 'styles');

/** Every `:has(...)` argument in a stylesheet, brackets balanced. */
const hasArguments = (css: string): string[] => {
  const found: string[] = [];
  let at = css.indexOf(':has(');

  // eslint-disable-next-line no-restricted-syntax -- scanning for balanced parens needs a loop
  while (at !== -1) {
    let depth = 0;
    let end = at + ':has('.length - 1;

    // eslint-disable-next-line no-restricted-syntax -- same
    for (let i = at + ':has('.length - 1; i < css.length; i++) {
      if (css[i] === '(') depth++;
      if (css[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    found.push(css.slice(at + ':has('.length, end));
    at = css.indexOf(':has(', end);
  }

  return found;
};

const stylesheets = readdirSync(STYLES)
  .filter((name) => name.endsWith('.css'))
  .map((name) => ({ name, css: readFileSync(join(STYLES, name), 'utf8') }));

describe('text-dependent state inside :has()', () => {
  it('reads every stylesheet, so the scan cannot pass by finding nothing', () => {
    expect(stylesheets.length).toBeGreaterThan(5);
    expect(stylesheets.some(({ css }) => css.includes(':has('))).toBe(true);
  });

  it('never puts :empty inside :has()', () => {
    const offenders = stylesheets.flatMap(({ name, css }) =>
      hasArguments(css)
        .filter((argument) => argument.includes(':empty'))
        .map((argument) => `${name}: :has(${argument})`));

    expect(offenders).toEqual([]);
  });
});
