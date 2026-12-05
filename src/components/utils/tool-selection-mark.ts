import { DATA_ATTR } from '../constants/data-attributes';

/**
 * Elements currently carrying a tool's selection mark.
 *
 * Capturing a caret asks whether any tool holds a selection, and the only way to
 * answer used to be a `querySelectorAll` over the whole editor. That runs once per
 * inserted block, so rendering a table — one insert per cell — scanned a growing
 * DOM once per cell. Keeping the marked elements here turns the common answer
 * ("none") into a Set lookup; when the Set is not empty the caller still scans, so
 * the answer it returns is unchanged.
 */
const marked = new Set<HTMLElement>();

/**
 * @param element - the element holding the selection
 * @param state - the selection to store on it
 */
export const setToolSelectionMark = (element: HTMLElement, state: string): void => {
  element.setAttribute(DATA_ATTR.toolSelection, state);
  marked.add(element);
};

/** @param element - the element to clear */
export const clearToolSelectionMark = (element: HTMLElement): void => {
  element.removeAttribute(DATA_ATTR.toolSelection);
  marked.delete(element);
};

/**
 * Whether any live element holds a tool selection. Drops elements that left the
 * document, so a destroyed tool cannot pin one here.
 */
export const hasToolSelectionMark = (): boolean => {
  for (const element of marked) {
    if (!element.isConnected) {
      marked.delete(element);
    }
  }

  return marked.size > 0;
};
