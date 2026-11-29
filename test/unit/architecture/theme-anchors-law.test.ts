import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Theme-anchor law.
 *
 * `docs/theme-anchors.md` is what an agent reads when someone asks for a
 * warmer editor. Its value is that it names a handful of anchors and says what
 * each one paints, instead of listing fifteen hundred tokens — but a reference
 * that names a token the palette does not declare is worse than none: the
 * agent writes it, nothing happens, and it has no way to find out why.
 *
 * Every `--blok-*` and `--desktop-*` the document names must be declared.
 */
const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (relative: string): string => readFileSync(join(REPO_ROOT, relative), 'utf-8');

describe('theme anchors law', () => {
  const doc = read('docs/theme-anchors.md');
  const declared = (sources: string[]): Set<string> => {
    const names = new Set<string>();

    for (const source of sources) {
      for (const [, name] of source.matchAll(/^\s*(--(?:blok|desktop)-[a-z0-9-]+)\s*:/gm)) names.add(name);
    }

    return names;
  };

  it('names only anchors the palette actually declares', () => {
    const palette = declared([
      read('src/styles/colors.css'),
      read('src/styles/tokens.css'),
      read('desktop/src/shell.css'),
    ]);
    // Only the backticked names in the anchor table and the shell sentence —
    // the prose also mentions families (`--blok-*`) and counter-examples
    // (`--bookmark-*`, `--shadow-*`) that are deliberately not declared.
    const named = [...doc.matchAll(/`(--(?:blok|desktop)-[a-z0-9-]+)`/g)]
      .map(([, name]) => name)
      .filter((name) => !name.endsWith('-*'));

    expect(named.length, 'The anchor document names no token at all.').toBeGreaterThan(8);
    expect(
      [...new Set(named.filter((name) => !palette.has(name)))].sort(),
      'docs/theme-anchors.md names a token no stylesheet declares. An agent ' +
        'would write it, nothing would happen, and it could not find out why.',
    ).toEqual([]);
  });

  it('keeps the shell count it quotes true', () => {
    const shell = [...declared([read('desktop/src/shell.css')])].filter((name) => name.startsWith('--desktop-'));

    // The document leans on "ten": it is the whole reason bridging the shell is
    // cheap rather than a migration.
    expect(shell.length, 'The --desktop-* count changed; docs/theme-anchors.md says ten.').toBe(10);
  });
});
