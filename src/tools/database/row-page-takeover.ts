/**
 * A row (or an inline database) opened as a full page takes over its whole
 * editor, like Notion's `/p/<id>`: the rest of the document and the page header
 * hide, and the URL names it (`#<id>?full`), so Back closes it and a reload
 * reopens it. It stays a block in this document; only the view changes.
 */

import { DATA_ATTR } from '../../components/constants/data-attributes';

interface TakeoverMarks {
  editor: string;
  path: string;
  /** The innermost holder on the path: the opened block's own. */
  target?: string;
}

// Each kind has its own marks, so a row page opened over a database page unmarks only its own.
const ROW_MARKS: TakeoverMarks = { editor: 'data-blok-database-row-page', path: 'data-blok-database-row-page-path' };
const DATABASE_MARKS: TakeoverMarks = {
  editor: 'data-blok-database-full-open',
  path: 'data-blok-database-full-open-path',
  target: 'data-blok-database-full-open-target',
};

export interface RowPageHash {
  rowId: string;
  full: boolean;
  tabId: string | null;
}

/** The row a `#rowId`, `#rowId?v=tab` or `#rowId?full` fragment names, or null without one. */
export const readRowPageHash = (): RowPageHash | null => {
  const hash = window.location.hash.slice(1);

  if (hash === '') return null;
  // Split before decoding: an encoded "?" in a row id is not the separator.
  const split = hash.indexOf('?');
  const params = new URLSearchParams(split === -1 ? '' : hash.slice(split + 1));

  try {
    return { rowId: decodeURIComponent(split === -1 ? hash : hash.slice(0, split)), full: params.has('full'), tabId: params.get('v') };
  } catch {
    // A malformed escape in someone else's hash.
    return null;
  }
};

const pageHash = (id: string): string => `#${encodeURIComponent(id)}?full`;

const urlWithout = (): string => `${window.location.pathname}${window.location.search}`;

class PageTakeover {
  /** A nested full page only releases attributes it added itself. */
  private marked: Array<{ element: HTMLElement; attribute: string }> = [];
  private header: HTMLElement | null = null;
  private hash: string | null = null;
  private pushed = false;

  constructor(private readonly wrapper: HTMLElement, private readonly marks: TakeoverMarks) {}

  public get isOpen(): boolean {
    return this.hash !== null;
  }

  public enter(id: string): void {
    this.unmark();
    const editor = this.wrapper.closest<HTMLElement>('[data-blok-editor]');

    if (editor === null) return;
    this.mark(editor, this.marks.editor);
    // Holders only: a write inside another block's tool would read as its edit.
    editor.querySelectorAll<HTMLElement>(`[${DATA_ATTR.element}]`).forEach((el) => {
      if (!el.contains(this.wrapper)) return;
      this.mark(el, this.marks.path);
      // The page's own blocks keep theirs; the blocks around it are not on the page.
      this.mark(el, DATA_ATTR.noControls);
    });
    const target = this.marks.target;

    const holder = this.wrapper.closest<HTMLElement>(`[${DATA_ATTR.element}]`);

    if (target !== undefined && holder !== null) this.mark(holder, target);
    const instance = editor.getAttribute('data-blok-instance');
    // A host may mount the page title outside the editor; the instance pairs them.
    const header = instance === null ? null : document.querySelector<HTMLElement>(`[data-blok-page-header][data-blok-instance="${CSS.escape(instance)}"]`);

    if (header !== null && !header.hidden) {
      header.hidden = true;
      this.header = header;
    }
    // The page starts at its top bar, like any page just opened.
    if (this.hash === null) this.wrapper.scrollIntoView?.({ block: 'start' });

    const hash = pageHash(id);

    if (this.hash === hash) return;
    this.hash = hash;
    this.pushed = window.location.hash !== hash;
    if (this.pushed) history.pushState(history.state, '', `${urlWithout()}${hash}`);
  }

  public leave(): void {
    this.unmark();
    const hash = this.hash;

    this.hash = null;
    // The user went back (or elsewhere) already: the entry is not ours to drop.
    if (hash === null || window.location.hash !== hash) return;
    if (this.pushed) {
      history.back();
    } else {
      history.replaceState(history.state, '', urlWithout());
    }
  }

  /** Torn down, not closed (a re-render, the editor going away): the URL still names the page. */
  public release(): void {
    this.unmark();
    this.hash = null;
  }

  private mark(element: HTMLElement, attribute: string): void {
    if (element.hasAttribute(attribute)) return;
    element.setAttribute(attribute, '');
    this.marked.push({ element, attribute });
  }

  private unmark(): void {
    this.marked.forEach(({ element, attribute }) => element.removeAttribute(attribute));
    this.marked = [];
    if (this.header !== null) this.header.hidden = false;
    this.header = null;
  }
}

export class RowPageTakeover extends PageTakeover {
  constructor(wrapper: HTMLElement) {
    super(wrapper, ROW_MARKS);
  }
}

export class DatabasePageTakeover extends PageTakeover {
  constructor(wrapper: HTMLElement) {
    super(wrapper, DATABASE_MARKS);
  }
}
