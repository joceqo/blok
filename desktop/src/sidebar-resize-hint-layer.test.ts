import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The resize hint hangs off the sidebar's right edge at `left: 100%`, so it is
 * drawn over the page beside it. The sidebar sets no stacking context of its
 * own, which puts the hint in the same one as the page's own chrome — and at
 * `z-index: 2` the sticky page toolbar, at 12, painted straight over it. The
 * hint showed up underneath the document's title.
 */
describe('the sidebar resize hint', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), 'src', file), 'utf8');
  const layerOf = (css: string, selector: string) => {
    const block = new RegExp(selector.replace(/[[\]]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css)?.[1] ?? '';
    return Number(/z-index:\s*(\d+)/.exec(block)?.[1] ?? NaN);
  };

  it('paints above the page chrome it overlaps, and below the menus and overlays', () => {
    const hint = layerOf(read('sidebar-modes.css'), '.sidebar-resize-tooltip');
    const shell = read('shell.css');
    expect(hint).toBeGreaterThan(layerOf(shell, '[data-desktop-page-toolbar]'));
    expect(hint).toBeGreaterThan(layerOf(shell, '[data-desktop-footer]'));
    // Still a hint, not a layer that buries a menu or a dialog.
    expect(hint).toBeLessThan(layerOf(shell, '[data-desktop-page-feedback]'));
  });
});
