import { describe, expect, it } from 'vitest';
import { parseLinks, schemaFromPageJson } from './index';

describe('parseLinks', () => {
  it('reads stored links and drops what is not one', () => {
    const link = { config: { databaseId: 'db', pageId: 'p', datePropertyId: 'd', calendarId: 'c', calendarTitle: 'Blok' }, state: { pairs: [], journal: [] } };

    expect(parseLinks(JSON.stringify([link, { config: {} }, 3]))).toEqual([link]);
    expect(parseLinks('pas du json')).toEqual([]);
    expect(parseLinks(null)).toEqual([]);
  });
});

describe('schemaFromPageJson', () => {
  it('finds the database block, flat or nested', () => {
    const schema = [{ id: 'p-date', type: 'date', name: 'Date' }];

    expect(schemaFromPageJson(JSON.stringify({ blocks: [{ id: 'x', type: 'paragraph', data: {} }, { id: 'db', type: 'database', data: { schema } }] }), 'db')).toEqual(schema);
    expect(schemaFromPageJson(JSON.stringify({ blocks: [{ id: 't', type: 'toggle', data: {}, children: [{ id: 'db', type: 'database', data: { schema } }] }] }), 'db')).toEqual(schema);
    expect(schemaFromPageJson('null', 'db')).toBeUndefined();
  });
});
