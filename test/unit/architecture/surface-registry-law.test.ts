import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { SURFACE } from '../../../src/components/constants/surfaces';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const tracked = (...globs: string[]): string[] =>
  execFileSync('git', ['ls-files', '--', ...globs], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((file) => file.length > 0);
const read = (relative: string): string => readFileSync(join(REPO_ROOT, relative), 'utf-8');

/**
 * Surface registry law.
 *
 * `data-blok-interface` is not decoration: the Tailwind preflight and every
 * utility are scoped to `:where([data-blok-interface], [data-blok-popover], …)`,
 * and `body-mount-scope-law` makes a root mounted on `document.body` carry one
 * of them. The value therefore names a SURFACE — a place UI lives — and that
 * name is what an extension would have to target.
 *
 * Four of them had a constant; sixteen were string literals written at the
 * mount site, with no list anywhere. A misspelling silently produced an
 * unscoped surface rather than an error, and nothing could enumerate what
 * surfaces exist.
 *
 * Every value written to the attribute must be registered here.
 */
const ATTRIBUTE = /data-blok-interface['"]?\s*,\s*['"]([a-z][a-z0-9-]*)['"]/g;

describe('surface registry law', () => {
  const registered = new Set<string>(Object.values(SURFACE));

  it('registers every surface name the source writes to data-blok-interface', () => {
    const unregistered: { file: string; value: string }[] = [];

    for (const relative of tracked('src/**/*.ts', 'src/**/*.tsx')) {
      const source = read(relative);
      for (const [, value] of source.matchAll(ATTRIBUTE)) {
        if (!registered.has(value)) unregistered.push({ file: relative, value });
      }
    }

    expect(
      unregistered,
      'A surface name written to data-blok-interface is missing from SURFACE ' +
        '(src/components/constants/surfaces.ts). Register it, then run ' +
        '`node scripts/generate-surfaces-dts.mjs`.',
    ).toEqual([]);
  });

  it('keeps every registered surface in use, so the list cannot rot', () => {
    // Mount sites now say `SURFACE.shell`, not `'shell'` — that is the point of
    // the registry. A name is in use when something reaches for its key, or
    // when a stylesheet selects on its value.
    const code = tracked('src/**/*.ts', 'src/**/*.tsx')
      .filter((file) => !file.endsWith('constants/surfaces.ts'))
      .map(read).join('\n');
    const styles = tracked('src/**/*.css').map(read).join('\n');

    const unused = Object.entries(SURFACE).filter(([key, value]) =>
      !code.includes(`SURFACE.${key}`) && !styles.includes(`data-blok-interface=${value}`)
      && !styles.includes(`data-blok-interface="${value}"`));

    expect(
      unused.map(([key]) => key),
      'A registered surface is reached for by nothing and selected by no stylesheet.',
    ).toEqual([]);
  });
});
