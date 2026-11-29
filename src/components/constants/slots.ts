/**
 * The places an extension may put something.
 *
 * A slot is a named list the core paints, and anyone may add an entry to it
 * without knowing where or when it will be drawn. `BlockTune` already works
 * this way — a third party registers by name and the core invokes it to
 * produce UI — but it has exactly one destination, the block-settings
 * popover. These names generalise that destination.
 *
 * EVERY NAME HERE IS A PUBLIC API, and under the published-types law removing
 * one is a breaking change. So each is born `experimental_`, following the
 * rule bb puts on its own plugin SDK: "Every new public Plugin SDK surface
 * starts with an `experimental_` prefix". A name loses the prefix only when
 * we accept holding it for good.
 *
 * `slot-registry-law` fails on a name used without being declared here.
 * After adding or renaming one, run `node scripts/generate-slots-dts.mjs`.
 */
export const SLOT = {
  /** Beside the workspace name, in the shell's header. The one graft point that already existed. */
  experimental_shellHeaderActions: 'shell.headerActions',
  /** The floating toolbar's actions row, beside ＋ and ⠿. */
  experimental_toolbarActions: 'editor.toolbarActions',
  /** Under the toolbox list, where the core already draws a footer. */
  experimental_toolboxFooter: 'editor.toolboxFooter',
} as const;

/** Any slot an entry may be added to. */
export type SlotName = (typeof SLOT)[keyof typeof SLOT];
