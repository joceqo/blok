/**
 * Factories for realistic Blok blocks.
 *
 * `test/unit/agent/database-seed.ts` builds the minimum a test needs to state
 * its point. These build the shapes a real workspace has and a hand-written
 * seed never does: several property types, a board view grouped on a real
 * property, rows whose values could have been typed by someone.
 *
 * Every value is seeded, so a fixture is the same on every run. Call
 * `resetSeed` before building anything you intend to compare.
 */
import { faker } from '@faker-js/faker/locale/fr';
import { Factory } from 'fishery';

import type {
  DatabaseData,
  DatabaseRowData,
  DatabaseViewConfig,
  PropertyDefinition,
  PropertyValue,
  SelectOption,
  ViewType,
} from '../../src/shared/database/types';

export interface SeededBlock<Data> {
  id: string;
  type: string;
  data: Data;
  content?: string[];
  parent?: string;
  /** Nested blocks, for the tools whose prose lives in a child. */
  children?: Array<SeededBlock<Record<string, unknown>>>;
}

const STATUSES = ['À faire', 'En cours', 'En relecture', 'Terminé'] as const;
const COLORS = ['gray', 'blue', 'green', 'orange', 'red'] as const;

/** Fractional-index style positions, in the order the fixtures are built. */
const position = (index: number): string => `a${index.toString(36)}`;

const id = (): string => faker.string.alphanumeric({ length: 12 });

const optionFactory = Factory.define<SelectOption>(({ sequence }) => ({
  id: id(),
  label: STATUSES[sequence % STATUSES.length]!,
  color: COLORS[sequence % COLORS.length]!,
  position: position(sequence),
}));

const propertyFactory = Factory.define<PropertyDefinition>(({ sequence, params }) => ({
  id: id(),
  name: params.name ?? faker.word.noun(),
  type: params.type ?? 'text',
  position: position(sequence),
}));

/** One value that the property's own type would accept. */
function valueFor(property: PropertyDefinition): PropertyValue {
  switch (property.type) {
    case 'title':
      return faker.company.catchPhrase();
    case 'select':
    case 'status':
      return faker.helpers.arrayElement(property.config?.options ?? []).id;
    case 'number':
      return faker.number.int({ min: 1, max: 89 });
    case 'date':
      return faker.date.between({ from: '2026-01-01', to: '2026-12-31' }).toISOString().slice(0, 10);
    case 'url':
      return faker.internet.url();
    case 'checkbox':
      return faker.datatype.boolean();
    case 'person':
      return [{ id: faker.string.uuid() }];
    default:
      return faker.lorem.sentence();
  }
}

/** The schema every generated database carries: one of each useful type. */
function schemaOf(): PropertyDefinition[] {
  const options = optionFactory.buildList(STATUSES.length);
  return [
    propertyFactory.build({ name: 'Nom', type: 'title' }),
    { ...propertyFactory.build({ name: 'Statut', type: 'select' }), config: { options } },
    propertyFactory.build({ name: 'Échéance', type: 'date' }),
    propertyFactory.build({ name: 'Charge', type: 'number' }),
    propertyFactory.build({ name: 'Lien', type: 'url' }),
    propertyFactory.build({ name: 'Responsable', type: 'person' }),
    propertyFactory.build({ name: 'Notes', type: 'text' }),
  ];
}

/**
 * A board groups on a property, and a board grouped on nothing renders empty:
 * it would look rich in a fixture and prove nothing. So the group column is
 * always the select property the schema guarantees.
 */
function viewsOf(types: ViewType[], schema: PropertyDefinition[]): DatabaseViewConfig[] {
  const grouping = schema.find((property) => property.type === 'select');
  return types.map((type, index) => ({
    id: id(),
    name: type === 'board' ? 'Tableau' : 'Table',
    type,
    position: position(index),
    sorts: [],
    filters: [],
    // Required by the tool: a view without it is refused on load.
    visibleProperties: schema.map((property) => property.id),
    ...(type === 'board' && grouping ? { groupBy: grouping.id } : {}),
  })) as DatabaseViewConfig[];
}

export interface DatabaseOptions {
  /** How many rows to hang under the database. */
  rows?: number;
  /** Which views to build, in order. The first one is the active view. */
  views?: ViewType[];
  title?: string;
}

/**
 * A database block and its row blocks, already linked through `content` and
 * `parent` the way the block tree expects.
 */
export function databaseBlocks(options: DatabaseOptions = {}): {
  database: SeededBlock<DatabaseData>;
  rows: Array<SeededBlock<DatabaseRowData>>;
} {
  const { rows: count = 5, views: viewTypes = ['table'], title } = options;
  const schema = schemaOf();
  const views = viewsOf(viewTypes, schema);
  const databaseId = id();
  const titleProperty = schema.find((property) => property.type === 'title');

  const rows = Array.from({ length: count }, (_, index) => {
    const properties = Object.fromEntries(
      schema.map((property) => [property.id, valueFor(property)])
    ) as Record<string, PropertyValue>;

    return {
      id: id(),
      type: 'database-row',
      parent: databaseId,
      content: [],
      data: {
        properties,
        position: position(index),
        ...(titleProperty ? { title: String(properties[titleProperty.id] ?? '') } : {}),
      } as DatabaseRowData,
    };
  });

  return {
    database: {
      id: databaseId,
      type: 'database',
      content: rows.map((row) => row.id),
      data: {
        title: title ?? faker.commerce.department(),
        schema,
        views,
        activeViewId: views[0]!.id,
      },
    },
    rows,
  };
}

/**
 * One content block, picked so a seeded page reads like something a person
 * wrote. The weights matter: prose dominates a real page, and a document made
 * of one callout per paragraph would be as unrealistic as twenty paragraphs.
 */
function contentBlock(): SeededBlock<Record<string, unknown>> {
  const kind = faker.helpers.weightedArrayElement([
    { value: 'paragraph', weight: 10 },
    { value: 'header', weight: 3 },
    { value: 'list', weight: 3 },
    { value: 'code', weight: 1 },
    { value: 'callout', weight: 1 },
    { value: 'quote', weight: 1 },
    { value: 'divider', weight: 1 },
  ]);

  const base = { id: id(), type: kind };
  switch (kind) {
    case 'header':
      return { ...base, data: { text: faker.lorem.sentence(4), level: faker.number.int({ min: 2, max: 4 }) } };
    case 'list':
      // One list item per block: Blok stores a list as sibling blocks, not as
      // an `items` array the way EditorJS does.
      return {
        ...base,
        data: {
          text: faker.lorem.sentence(),
          style: faker.helpers.arrayElement(['unordered', 'ordered', 'checklist']),
        },
      };
    case 'code':
      return { ...base, data: { code: `const ${faker.word.noun()} = ${faker.number.int(99)};`, language: 'javascript' } };
    case 'callout':
      // The tool itself takes only an emoji; the prose is a child paragraph.
      return {
        ...base,
        data: { emoji: faker.helpers.arrayElement(['💡', '⚠️', '📌']) },
        children: [{ id: id(), type: 'paragraph', data: { text: faker.lorem.sentence() } }],
      };
    case 'quote':
      return { ...base, data: { text: faker.lorem.sentence() } };
    case 'divider':
      return { ...base, data: {} };
    default:
      return { ...base, data: { text: faker.lorem.paragraph() } };
  }
}

/** `count` content blocks, in the order they would appear on a page. */
export function contentBlocks(count = 10): Array<SeededBlock<Record<string, unknown>>> {
  return Array.from({ length: count }, () => contentBlock());
}

/**
 * Fix the generator so a fixture is reproducible. It rewinds fishery's
 * sequences too: without that the ids keep marching forward and two runs with
 * the same seed still differ.
 */
export function resetSeed(seed = 42): void {
  faker.seed(seed);
  optionFactory.rewindSequence();
  propertyFactory.rewindSequence();
}
