import type { OutputData } from '@bloklabs/core/full';

/**
 * A database row's body lives in its own document (server migration 31), so the
 * page holding the database stops loading it: measured 2062→702 ms on a real
 * page of 179 rows.
 *
 * This file holds the part that decides WHICH document a row page opens. It
 * imports types only — no editor — so it can be tested without the bundle
 * alias `@bloklabs/core/full`, which the desktop test config does not define.
 */
export interface RowPagesDeps {
  /** Blok's id for a document — the same one the main editor uses, or the row joins a different room. */
  documentId(pageId: string): string;
  tools: Record<string, unknown>;
  locale: string;
  remote?: {
    /** `${server}/api/blok` */
    server: string;
    ticket(doc: string): Promise<string>;
    user: { id: string; name: string };
  };
  local?: {
    read(pageId: string): Promise<OutputData | null>;
    write(pageId: string, data: OutputData): Promise<void>;
  };
  /** Opens the row's page as a full page in the app's own page area. */
  navigate?(pageId: string): void;
  readOnly?: boolean;
}

/**
 * The options an editor on a row page is built with.
 *
 * Every channel must name the ROW's document. A wrong `documentId` joins the
 * wrong room and the row shows another page's body — silently, since both are
 * valid documents.
 * @param pageId - the row's page
 * @param holder - where the editor is drawn
 * @param deps - how this host addresses and stores pages
 */
export function rowPageEditorOptions(pageId: string, holder: HTMLElement, deps: RowPagesDeps): Record<string, unknown> {
  return {
    holder,
    tools: deps.tools,
    readOnly: deps.readOnly === true,
    i18n: { locale: deps.locale },
    documentId: deps.documentId(pageId),
    ...(deps.remote === undefined
      ? {
        persistence: {
          load: () => deps.local?.read(pageId) ?? Promise.resolve(null),
          save: (data: OutputData) => deps.local?.write(pageId, data) ?? Promise.resolve(),
        },
      }
      : {
        server: deps.remote.server,
        // `doc` defaults to this page: the row's room, never the parent's.
        ticket: ({ doc }: { doc?: string } = {}) => deps.remote?.ticket(doc ?? pageId),
        user: { id: deps.remote.user.id },
        collaboration: { doc: pageId, user: { name: deps.remote.user.name }, offline: false },
      }),
  };
}
