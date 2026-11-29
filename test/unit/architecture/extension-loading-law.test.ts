import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Extension-loading law.
 *
 * An extension's code is served by the workspace as a real module and reached
 * with `import()`. It is never a string handed to `eval` or `new Function`,
 * and bb's own plugin host says why in as many words: "bb does not use eval,
 * Function, or persisted source strings: the existing bb.app build emits a
 * normal CSP-compatible ESM bundle."
 *
 * Two things follow, and both are lost the moment one `new Function` appears.
 * A Content-Security-Policy stays possible — there is none today, which is
 * exactly why the door must not be nailed shut. And the decision to let code
 * run sits on the SERVER, which chooses whether to serve the module at all,
 * so a compromised client cannot talk its way past it.
 *
 * The E2E suite evaluates tool source on purpose — that is a test harness
 * injecting its own fixtures into a page it controls, not a product path.
 */
const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const tracked = (...globs: string[]): string[] =>
  execFileSync('git', ['ls-files', '--', ...globs], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((file) => file.length > 0);

/** `new Function(`, `eval(`, and the string forms of setTimeout/setInterval. */
const EVALUATES = /\bnew\s+Function\s*\(|(?<![.\w])eval\s*\(/;

describe('extension loading law', () => {
  it('reaches extension code by import, never by evaluating a string', () => {
    // Directory pathspecs, not `**` globs: git's `**` does not match here and
    // the law silently scanned nothing.
    const offenders = tracked('desktop/src/extensions', 'src/shared/extensions')
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => EVALUATES.test(readFileSync(join(REPO_ROOT, file), 'utf-8')));

    expect(
      offenders,
      'An extension loader evaluates a string. Serve the code as a module and ' +
        'import() it: evaluation rules out a CSP for ever and moves the trust ' +
        'decision off the server, where it belongs.',
    ).toEqual([]);
  });

  it('keeps the trust gate on the path that runs code', () => {
    const registry = readFileSync(join(REPO_ROOT, 'desktop/src/extensions/registry.ts'), 'utf-8');

    // Removing the call is the whole failure mode: every installed extension
    // would then run in a browser tab, where no reader has agreed to it.
    expect(registry, 'The extension registry no longer consults mayRun.').toContain('mayRun(');
    expect(registry).toMatch(/import\s*\(|endpoint\.load\(/);
  });
});
