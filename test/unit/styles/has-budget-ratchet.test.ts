import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

/**
 * A ratchet on `:has()`. The count per stylesheet may fall, never rise.
 *
 * Chrome re-evaluates every `:has()` rule in the document on every DOM
 * mutation, whether the rule matches anything or not — the cost is paid for
 * having loaded it. Measured in Chrome on a real page (190 blocks, 179 table
 * rows), a plain line break:
 *
 *   with the 325 rules the page loads            124 ms
 *   keeping only the 65 focus/hover ones          25 ms
 *   with none                                      8 ms
 *
 * So the structural ones — `X:has(> [data-attr])`, which simply ask whether a
 * child is there — are worth ~99 ms on their own, and converting them pays
 * before the job is finished. The focus/hover ones are left alone: tracking
 * those in JS would cost more than it saves.
 *
 * The cure is always the same, and it leaves the CSS nearly unchanged: the code
 * that builds the DOM already knows the answer, so it marks the element and the
 * rule reads the mark.
 *
 *   `.sep:has(+ .size:empty)`  ->  `.sep[hidden]`               (image.css)
 *   `[…form]:has(> […access])` ->  `[…form][…form-builder]`     (database.css)
 *   `[…row]:has(> […icon])`    ->  `[…row][data-has-icon]`      (the control
 *                                                                already set it)
 *
 * Lower a number here when you convert one. Never raise one: a new `:has()` is
 * a new tax on every keystroke in every document, not a local cost.
 *
 * The recipe, the pitfalls and how to measure: `docs/has-conversion.md`.
 */

const STYLES = join(process.cwd(), 'src', 'styles');

/**
 * What each stylesheet is still allowed. Zero is the goal for everything the
 * JS can answer; what remains at the end should only be focus/hover.
 */
const BUDGET: Readonly<Record<string, number>> = {
  'ask-ai-icons.css': 1,
  'assistant.css': 6,
  'bookmark.css': 1,
  'database.css': 107,
  'embed.css': 3,
  'emoji-picker.css': 3,
  'field.css': 2,
  'image.css': 4,
  'link-picker.css': 4,
  'main.css': 4,
  'notifier-card.css': 8,
  'page-title.css': 2,
  'popover-animation.css': 1,
  'presence.css': 2,
  'slash-search.css': 1,
  'table-of-contents.css': 1,
  'tables.css': 3,
  'video.css': 8,
};

const sheets = (): Array<{ name: string; css: string }> => {
  const read = (dir: string, prefix: string): Array<{ name: string; css: string }> =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory()) {
        return read(join(dir, entry.name), `${prefix}${entry.name}/`);
      }

      return entry.name.endsWith('.css')
        ? [{ name: `${prefix}${entry.name}`, css: readFileSync(join(dir, entry.name), 'utf8') }]
        : [];
    });

  return read(STYLES, '');
};

const counts = (): Record<string, number> =>
  Object.fromEntries(
    sheets()
      .map(({ name, css }) => [name, (css.match(/:has\(/g) ?? []).length] as const)
      .filter(([, n]) => n > 0)
  );

describe(':has() budget', () => {
  it('reads the stylesheets, so an empty scan cannot pass for success', () => {
    expect(sheets().length).toBeGreaterThan(20);
  });

  it('never grows, per stylesheet', () => {
    const over = Object.entries(counts())
      .filter(([name, n]) => n > (BUDGET[name] ?? 0))
      .map(([name, n]) => `${name}: ${n} > ${BUDGET[name] ?? 0}`);

    expect(over).toEqual([]);
  });

  it('keeps the budget honest when one is converted', () => {
    const now = counts();
    const stale = Object.entries(BUDGET)
      .filter(([name, allowed]) => (now[name] ?? 0) < allowed)
      .map(([name, allowed]) => `${name}: ${now[name] ?? 0} left, budget still says ${allowed} — lower it`);

    expect(stale).toEqual([]);
  });
});
