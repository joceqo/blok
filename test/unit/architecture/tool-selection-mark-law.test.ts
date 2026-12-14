// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { globSync } from 'node:fs';

import { expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../../..');

/**
 * Capturing a caret asks whether any tool holds a selection. It answers from the
 * registry in `tool-selection-mark.ts`, so a mark written straight onto an element
 * is invisible to it and the selection is silently dropped from the undo step.
 * Every writer must go through the helper.
 */
it('only the registry writes the tool-selection mark', () => {
  const files = globSync('src/**/*.ts', { cwd: repoRoot })
    .filter((file) => !file.endsWith('tool-selection-mark.ts'));

  const offenders = files.filter((file) => {
    const source = readFileSync(resolve(repoRoot, file), 'utf8');

    return /(?:set|remove|toggle)Attribute\(\s*(?:DATA_ATTR\.toolSelection|['"`]data-blok-tool-selection['"`])/.test(source);
  });

  expect(offenders).toEqual([]);
});
