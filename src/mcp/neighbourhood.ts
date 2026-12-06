/**
 * The thread above a block.
 *
 * Reading a block by its id answers the block and nothing else — a sentence
 * lifted out of its paragraph. A reader who followed an anchor needs to know
 * which page they landed in, which section holds the block, and what sits on
 * either side of it before the text means anything.
 */

/** One block as `blok_read` answers it. */
export interface ReadBlock {
  id: string;
  type: string;
  text?: string;
  /** The outline cut this block's text short. */
  truncated?: boolean;
  attrs?: { level?: number };
}

export interface Neighbourhood {
  /** The page the block belongs to. */
  page?: string;
  /**
   * Where the block sits, counting from 1, and how many blocks the page holds.
   *
   * It answers the question a reader asks next: is there more to look at? A
   * block 3 of 7 needs no second call; a block 42 of 118 is a fragment.
   */
  at?: number;
  of?: number;
  /**
   * How much text the page holds, in characters.
   *
   * 86 blocks says nothing about the weight: it can be a page of one-word list
   * items or a dissertation. This is a FLOOR, not a count — the outline it is
   * read from cuts long blocks short, and `partial` says so when it did.
   */
  chars?: number;
  partial?: boolean;
  /** The nearest heading above it, and how deep that heading sits. */
  section?: { text: string; level: number };
  /** The block just before it in reading order, and the one just after. */
  before?: { id: string; type: string; text?: string };
  after?: { id: string; type: string; text?: string };
}

/** Shorten a neighbour: it situates the block, it does not replace reading it. */
function brief(block: ReadBlock | undefined, limit: number): Neighbourhood['before'] {
  if (block === undefined) return undefined;
  const text = block.text ?? '';

  return {
    id: block.id,
    type: block.type,
    ...(text === '' ? {} : { text: text.length > limit ? text.slice(0, limit) + '…' : text }),
  };
}

/**
 * Situate `id` inside `outline`, the page read in reading order.
 *
 * `title` is the page's own title, which no block carries.
 */
export function neighbourhoodOf(
  id: string,
  outline: readonly ReadBlock[],
  title?: string,
  limit = 120,
): Neighbourhood | undefined {
  const at = outline.findIndex((block) => block.id === id);

  if (at === -1) return undefined;

  // The nearest heading ABOVE the block: the section a reader would say it is in.
  let section: Neighbourhood['section'];

  for (let index = at - 1; index >= 0; index -= 1) {
    const block = outline[index];

    if (block?.type === 'header' && block.text !== undefined && block.text !== '') {
      section = { text: block.text, level: block.attrs?.level ?? 2 };
      break;
    }
  }

  return {
    ...(title === undefined || title === '' ? {} : { page: title }),
    at: at + 1,
    of: outline.length,
    chars: outline.reduce((sum, block) => sum + (block.text?.length ?? 0), 0),
    ...(outline.some((block) => block.truncated === true) ? { partial: true } : {}),
    ...(section === undefined ? {} : { section }),
    ...(brief(outline[at - 1], limit) === undefined ? {} : { before: brief(outline[at - 1], limit) }),
    ...(brief(outline[at + 1], limit) === undefined ? {} : { after: brief(outline[at + 1], limit) }),
  };
}

/** The thread for every block a caller asked for by id, keyed by id. */
export function neighbourhoods(
  ids: readonly string[],
  outline: readonly ReadBlock[],
  title?: string,
  limit = 120,
): Record<string, Neighbourhood> | undefined {
  const found = ids
    .map((id) => [id, neighbourhoodOf(id, outline, title, limit)] as const)
    .filter((pair): pair is readonly [string, Neighbourhood] => pair[1] !== undefined);

  return found.length === 0 ? undefined : Object.fromEntries(found);
}
