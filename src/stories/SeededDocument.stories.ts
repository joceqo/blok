/**
 * Documents built by the seed factories, not by hand.
 *
 * Every other story in this folder carries its own three-paragraph fixture,
 * written to exercise one behaviour. That is right for a behaviour, and wrong
 * for a look: a page of "First block for testing" never shows how a real
 * document breathes — the long paragraph next to the short one, the heading
 * that lands mid-screen, the database whose column is wider than its values.
 *
 * These stories read their blocks from `test/factories/blok.ts`, the same
 * generator the seeding scripts use. The seed is fixed, so the page is the same
 * on every run and a visual diff means a real change.
 */
import type { Meta, StoryObj } from '@storybook/html-vite';

import { contentBlocks, databaseBlocks, resetSeed, type SeededBlock } from '../../test/factories/blok';

import { createEditorContainer } from './helpers';

import type { OutputData } from '@/types';

type Seeded = SeededBlock<Record<string, unknown>>;

/**
 * The factories answer a tree, because that is what `block.insert` takes.
 * `OutputData` is flat: a parent names its children in `content`, each child
 * names its parent, and the children follow their parent in the array.
 */
function flatten(blocks: Seeded[], parent?: string): OutputData['blocks'] {
  return blocks.flatMap((block) => {
    const { children, ...rest } = block;
    const self = {
      ...rest,
      ...(parent === undefined ? {} : { parent }),
      ...(children?.length ? { content: children.map((child) => child.id) } : {}),
    };

    return [self, ...(children?.length ? flatten(children, block.id) : [])];
  }) as OutputData['blocks'];
}

/** A document, generated once at module load so the stories never drift apart. */
function document(seed: number, build: () => Seeded[]): OutputData {
  resetSeed(seed);

  // A fixed time too: `Date.now()` in a fixture is a diff on every run.
  return { time: 1764000000000, version: '1.0.0', blocks: flatten(build()) };
}

const prose = document(42, () => contentBlocks(18));
const short = document(7, () => contentBlocks(5));

const table = document(11, () => {
  const { database, rows } = databaseBlocks({ rows: 8, views: 2, title: 'Feuille de route' });

  // The rows are the database's children: flat in the array, named in `content`.
  return [{ ...database, children: rows } as Seeded];
});

const meta: Meta = {
  title: 'Documents/Semés',
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'Des pages générées par `test/factories/blok.ts`, à graine fixe. ' +
          'Le même générateur sert aux scripts de seed, donc ce que montre Storybook ' +
          'est ce que produit un espace de démonstration.',
      },
    },
  },
};

export default meta;

type Story = StoryObj;

/** A page of prose: the proportions a hand-written fixture never has. */
export const Page: Story = {
  render: () => createEditorContainer({ data: prose, minHeight: 600 }),
};

/** The same generator, five blocks: what an empty-ish page looks like. */
export const PageCourte: Story = {
  render: () => createEditorContainer({ data: short, minHeight: 260 }),
};

/** A database with its schema, its rows and two views. */
export const BaseDeDonnees: Story = {
  render: () => createEditorContainer({ data: table, minHeight: 500 }),
};

/** The reading side: no toolbar, no caret, the document as a visitor sees it. */
export const LectureSeule: Story = {
  render: () => createEditorContainer({ data: prose, readOnly: true, minHeight: 600 }),
};
