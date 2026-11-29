/**
 * The acts of the core an extension may intercept.
 *
 * This list is what makes "the core has no private API" true or false. An
 * operation named here can be watched, have its input rewritten, be refused,
 * or be answered in place of — so naming one is handing over a decision the
 * core used to make alone.
 *
 * It starts deliberately short. Every name is a public API under the
 * published-types law, and the cost of a name that turned out to be the wrong
 * seam is paid by every consumer. So each is born `experimental_`, as bb does
 * for its own plugin SDK, and a name is added when something actually needs
 * it — not in anticipation.
 *
 * After adding or renaming one, run `node scripts/generate-operations-dts.mjs`.
 */
export const OPERATION = {
  /** A block is about to be inserted. Input names the tool and where it goes. */
  experimental_blockInsert: 'block.insert',
  /** A block is about to be removed. */
  experimental_blockRemove: 'block.remove',
  /** The document is about to be saved. */
  experimental_documentSave: 'document.save',
} as const;

/** Any operation a hook may be registered on. */
export type OperationName = (typeof OPERATION)[keyof typeof OPERATION];
