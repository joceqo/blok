/**
 * Every place Blok's UI lives, by the name `data-blok-interface` carries.
 *
 * The attribute is not decoration. Tailwind's preflight and every utility are
 * scoped to `:where([data-blok-interface], [data-blok-popover], …)`, the
 * runtime theme-token sheet targets the same roots, and `body-mount-scope-law`
 * makes any root mounted on `document.body` carry one of them. So the value
 * names a SURFACE, and a surface is what a host — or an extension — has to be
 * able to point at.
 *
 * Four of these had a constant; the other sixteen were string literals written
 * at the mount site, with no list anywhere. A misspelling produced an unscoped
 * surface in silence rather than an error, and nothing could answer "what
 * surfaces are there?".
 *
 * `surface-registry-law` fails on a value written to the attribute that is not
 * registered here, and on a registered name that has fallen out of use.
 * After adding or renaming one, run `node scripts/generate-surfaces-dts.mjs`.
 */
export const SURFACE = {
  /** The editor wrapper. `isolation.css` resets it with `all: initial`. */
  editor: 'blok',
  /** The page title header — deliberately NOT `blok`, or the reset would hit it. */
  pageTitle: 'page-title',
  inlineToolbar: 'inline-toolbar',
  tooltip: 'tooltip',
  /** The desktop and hosted shell around the editor. */
  shell: 'shell',
  /** The Ask AI prompt bar and its live preview. */
  assistant: 'assistant',
  /** The find bar, and the lens that marks the match being read. */
  find: 'find',
  findLens: 'find-lens',
  notifier: 'notifier',
  leaveBanner: 'leave-banner',
  /** Hover cards: a link's target, and an annotation's thread. */
  linkHoverCard: 'link-hover-card',
  annotationCard: 'annotation-card',
  /** What a block looks like while it is being dragged, and where it would land. */
  blockPreview: 'block-preview',
  dragPreview: 'drag-preview',
  tableDragGhost: 'table-drag-ghost',
  /** A page's own header, above its content. */
  pageHeader: 'page-header',
  formDropZone: 'form-drop-zone',
  databaseDateError: 'database-date-error',
  databaseLayoutBuilder: 'database-layout-builder',
  /** The playground's radius gallery. */
  radiusGallery: 'radius-gallery',
} as const;

/** Any name `data-blok-interface` may carry. */
export type Surface = (typeof SURFACE)[keyof typeof SURFACE];
