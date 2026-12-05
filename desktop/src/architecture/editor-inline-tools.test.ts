import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * `defaultTools` is paragraph, header and list: block tools only. The app built
 * its tool map from it, so the editor knew no inline tool at all and selecting
 * a phrase opened a toolbar holding nothing but the two entries core supplies
 * by itself — "Texte" and "Demander à l'IA". No bold, no italic, no link.
 *
 * What `allTools` must carry is pinned next to the bundle itself, in
 * `test/unit/full.test.ts`.
 */
describe('the editor the workspace opens', () => {
  const source = readFileSync(join(process.cwd(), 'src/workspace.ts'), 'utf8');

  it('builds its tools from the bundle that carries the inline ones', () => {
    expect(source).toMatch(/\.{3}allTools/);
    expect(source).not.toMatch(/\.{3}defaultTools/);
  });
});
