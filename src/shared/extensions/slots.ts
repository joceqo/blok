import { SLOT, type SlotName } from '../../components/constants/slots';

/**
 * One entry in a slot.
 *
 * `id` is the key, and a slot keeps one winner per key. That is not a
 * convenience: it is how an extension deliberately REPLACES another's
 * contribution instead of sitting beside it, and how reinstalling the same
 * extension does not leave two of its buttons behind.
 */
export interface SlotEntry {
  id: string;
  render(): HTMLElement;
}

export interface SlotRegistry {
  /** Adds an entry and hands back its remover. The remover runs at most once. */
  add(slot: SlotName, entry: SlotEntry): () => void;
  /** Rewrites the entry under `id`, whoever added it. */
  wrap(slot: SlotName, id: string, change: (entry: SlotEntry) => SlotEntry): void;
  entries(slot: SlotName): SlotEntry[];
}

const declared = new Set<string>(Object.values(SLOT));

/**
 * Creates a slot registry for one editor, or one shell.
 *
 * Per instance, not global: two editors on a page must not paint each other's
 * entries, and tearing one down must not empty the other.
 */
export function createSlots(): SlotRegistry {
  const filled = new Map<SlotName, Map<string, SlotEntry>>();
  const of = (slot: SlotName): Map<string, SlotEntry> => {
    let entries = filled.get(slot);

    if (!entries) filled.set(slot, entries = new Map());

    return entries;
  };

  return {
    add(slot, entry) {
      // A name nobody declared is a mistake, not a new slot: silently keeping
      // it would mean the entry is never painted and nothing ever says why.
      if (!declared.has(slot)) throw new Error(`Unknown slot "${slot}". Declare it in src/components/constants/slots.ts.`);
      of(slot).set(entry.id, entry);

      let removed = false;

      return () => {
        // At most once: a disposer called twice during teardown must not take
        // a later entry that reused the id with it.
        if (removed) return;
        removed = true;
        if (of(slot).get(entry.id) === entry) of(slot).delete(entry.id);
      };
    },
    wrap(slot, id, change) {
      const entry = filled.get(slot)?.get(id);

      if (entry) of(slot).set(id, change(entry));
    },
    entries(slot) {
      return [...(filled.get(slot)?.values() ?? [])];
    },
  };
}
