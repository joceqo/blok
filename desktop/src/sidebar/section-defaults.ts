import type { PageSort } from './navigation-layout';

/**
 * How a section orders its pages when the user has not chosen.
 *
 * Only "Récents" sorts by last edit — that is what the section is. Elsewhere
 * it made the tree move under the reader: opening a page lets the sync write,
 * which lifts it to the top and pushes every sibling down a row.
 */
export function defaultSort(section: string): PageSort {
  return section === 'recents' ? 'edited' : 'manual';
}
