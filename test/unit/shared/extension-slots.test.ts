import { describe, expect, it } from 'vitest';

import { SLOT } from '../../../src/components/constants/slots';
import { createSlots } from '../../../src/shared/extensions/slots';

const item = (id: string, label = id) => ({ id, render: (): HTMLElement => {
  const node = document.createElement('button');

  node.textContent = label;

  return node;
} });

describe('a slot', () => {
  it('hands back what was added, in the order it was added', () => {
    const slots = createSlots();

    slots.add(SLOT.experimental_shellHeaderActions, item('a'));
    slots.add(SLOT.experimental_shellHeaderActions, item('b'));

    expect(slots.entries(SLOT.experimental_shellHeaderActions).map(e => e.id)).toEqual(['a', 'b']);
  });

  it('keeps one winner per id, so two extensions cannot both own a place', () => {
    const slots = createSlots();

    slots.add(SLOT.experimental_shellHeaderActions, item('sync', 'premier'));
    slots.add(SLOT.experimental_shellHeaderActions, item('sync', 'second'));

    const entries = slots.entries(SLOT.experimental_shellHeaderActions);

    expect(entries).toHaveLength(1);
    // The later one wins: that is how an extension deliberately replaces
    // another's contribution rather than sitting beside it.
    expect(entries[0].render().textContent).toBe('second');
  });

  it('removes exactly what the adder put there, and nothing else', () => {
    const slots = createSlots();

    slots.add(SLOT.experimental_shellHeaderActions, item('keep'));
    const remove = slots.add(SLOT.experimental_shellHeaderActions, item('drop'));

    remove();
    expect(slots.entries(SLOT.experimental_shellHeaderActions).map(e => e.id)).toEqual(['keep']);
    // A remover is called at most once, so a disposer that runs twice during
    // teardown cannot take a later entry with it.
    slots.add(SLOT.experimental_shellHeaderActions, item('drop', 'revenu'));
    remove();
    expect(slots.entries(SLOT.experimental_shellHeaderActions).map(e => e.id)).toEqual(['keep', 'drop']);
  });

  it('lets an entry be rewritten in place, without knowing who added it', () => {
    const slots = createSlots();

    slots.add(SLOT.experimental_shellHeaderActions, item('sync', 'avant'));
    slots.wrap(SLOT.experimental_shellHeaderActions, 'sync', (entry) => ({
      ...entry,
      render: () => {
        const node = entry.render();

        node.textContent = 'après';

        return node;
      },
    }));

    expect(slots.entries(SLOT.experimental_shellHeaderActions)[0].render().textContent).toBe('après');
  });

  it('refuses a slot nobody declared, rather than inventing one silently', () => {
    const slots = createSlots();

    expect(() => slots.add('shell.nowhere' as never, item('a'))).toThrow(/shell\.nowhere/);
    expect(slots.entries('shell.nowhere' as never)).toEqual([]);
  });
});
