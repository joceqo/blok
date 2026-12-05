// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { DATABASE_ACTIONS } from '../../../../src/shared/tool-descriptions/database';

import type { ToolActionDeclaration } from '../../../../types/tools/tool-description';

const action = (name: string): ToolActionDeclaration => {
  const found = DATABASE_ACTIONS.find(each => each.name === name);

  if (found === undefined) {
    throw new Error(`Missing database action "${name}".`);
  }

  return found;
};

const changesSchema = (): Record<string, Record<string, unknown>> => {
  const args = action('updateView').args as { properties: { changes: { properties: Record<string, Record<string, unknown>> } } };

  return args.properties.changes.properties;
};

describe('what the database commands tell a caller', () => {
  it('create promises Status only where a board groups by it', () => {
    const { summary } = action('create');

    expect(summary).toContain('Title');
    expect(summary).toMatch(/board/i);
    // The old wording promised Status to every layout, and the action gave it to every layout.
    expect(summary).not.toMatch(/^Create a database with a Title and a Status property/);
  });

  it('addRow says where a row page body is written', () => {
    const { guidance } = action('addRow');

    expect(guidance).toContain('markdown.insert');
    expect(guidance).toContain('parentId');
  });

  it('updateView names the keys changes takes, and what replaces the ones it refuses', () => {
    const changes = changesSchema();

    expect(Object.keys(changes)).toContain('properties');
    expect(changes).not.toHaveProperty('visibleProperties');

    const entry = (changes.properties as { anyOf: Array<{ items?: { properties?: Record<string, unknown> } }> })
      .anyOf.find(each => each.items !== undefined)?.items?.properties ?? {};

    expect(Object.keys(entry)).toEqual(expect.arrayContaining(['id', 'visible']));
    // The trap: a caller reads visibleProperties in the saved view and sends it back here.
    const args = action('updateView').args as { properties: { changes: { description: string } } };

    expect(args.properties.changes.description).toContain('visibleProperties');
    expect(args.properties.changes.description).toContain('properties');
  });
});
