import { Blok } from '@bloklabs/core/full';
import type { DatabaseRowPages } from '@bloklabs/core/full';
import { rowPageEditorOptions, type RowPagesDeps } from './row-pages-options';

export type { RowPagesDeps };

/**
 * The host side of database row pages.
 *
 * `lookup` answers null: since server migration 33 a row carries its own
 * `pageId`, so there is no row→page directory to consult. `copyFromLegacy` and
 * `reconcileLegacy` belong to the OTHER migration — a legacy body kept in a
 * richText property — which this host does not perform; they refuse rather than
 * invent a page, and the row keeps its legacy body untouched.
 * @param deps - how this host addresses and stores pages
 */
export function createRowPages(deps: RowPagesDeps): DatabaseRowPages {
  return {
    async lookup() {
      return null;
    },
    copyFromLegacy() {
      return Promise.reject(new Error('Row pages are created by the server migration, not by the editor'));
    },
    reconcileLegacy() {
      return Promise.reject(new Error('Row pages are created by the server migration, not by the editor'));
    },
    mount(pageId: string, holder: HTMLElement) {
      const instance = new Blok(rowPageEditorOptions(pageId, holder, deps) as ConstructorParameters<typeof Blok>[0]);

      return {
        destroy() {
          // The drawer can close while the editor is still booting; destroying
          // before isReady throws and leaves the holder half-built.
          void instance.isReady.then(() => instance.destroy()).catch(() => undefined);
        },
      };
    },
    ...(deps.navigate === undefined ? {} : { navigate: (pageId: string) => deps.navigate?.(pageId) }),
  };
}
