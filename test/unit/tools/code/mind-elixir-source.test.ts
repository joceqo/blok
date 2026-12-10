import { describe, expect, it } from 'vitest';

import { normalizeFenceLang } from '../../../../src/markdown/fence-language';
import { mindMapAtDepth, mindMapDepth, mindMapPath, mindMapReference, parseMindElixirSource, projectMindMap, searchMindMap } from '../../../../src/tools/code/mind-elixir-source';

describe('Mind Elixir snippet source', () => {
  it('recognizes the snippet fence and preserves Atlas labels and branch direction', () => {
    const source = `mindmap
  Nexenture
    Calendriers:::right
      Check-in
        Liens de check-in
    ["Ciblage (niveaux & bulles)"]:::left new
      Groupes`;
    const data = parseMindElixirSource(source);

    expect(normalizeFenceLang('mind-elixir')).toBe('mind-elixir');
    expect(data.nodeData.children).toMatchObject([
      { topic: 'Calendriers', direction: 1, children: [{ topic: 'Check-in', children: [{ topic: 'Liens de check-in' }] }] },
      { topic: 'Ciblage (niveaux & bulles)', direction: 0 },
    ]);

    const first = mindMapAtDepth(data, 1);
    const second = mindMapAtDepth(data, 2);

    expect(first.nodeData.expanded).toBe(true);
    expect(first.nodeData.children?.[0].expanded).toBe(false);
    expect(second.nodeData.children?.[0].expanded).toBe(true);
    expect(second.nodeData.children?.[0].children?.[0].expanded).toBe(false);
    expect(data.nodeData.children?.[0].expanded).toBeUndefined();
  });

  it('imports JSON hierarchy without passing through HTML or resource-loading fields', () => {
    const data = parseMindElixirSource(JSON.stringify({
      nodeData: {
        id: 'nexenture', topic: '<img src=x>', dangerouslySetInnerHTML: '<img src=x>',
        children: [{ id: 'feeds', topic: 'Feeds', hyperLink: 'https://example.com' }],
      },
    }));

    expect(data.nodeData).toEqual({ id: 'nexenture', topic: '<img src=x>', children: [{ id: 'feeds', topic: 'Feeds' }] });
  });

  it('counts all levels and preserves page links only on their declared nodes', () => {
    const data = parseMindElixirSource(`mindmap
  Nexenture
    Calendriers
      Événements
        Inscriptions
          Confirmation
            Détails
              %% page: docs-confirmation
    Tenants
      %% page: tenants-01`);
    const expanded = mindMapAtDepth(data, 5, (pageId) => `?page=${pageId}`);
    const [calendars, tenants] = expanded.nodeData.children ?? [];

    expect(mindMapDepth(data.nodeData)).toBe(5);
    expect(calendars?.hyperLink).toBeUndefined();
    expect(calendars?.children?.[0].children?.[0].children?.[0].children?.[0].hyperLink).toBe('?page=docs-confirmation');
    expect(tenants?.hyperLink).toBe('?page=tenants-01');
    expect(data.nodeData.children?.[1].hyperLink).toBeUndefined();
  });

  it('accepts a safe page ID in JSON and ignores a URL in its place', () => {
    const data = parseMindElixirSource(JSON.stringify({
      topic: 'Atlas',
      children: [{ topic: 'Tenants', pageId: 'tenants-01' }, { topic: 'Example', pageId: 'https://example.com' }],
    }));

    expect(data.nodeData.children?.map((node) => node.metadata?.pageId)).toEqual(['tenants-01', undefined]);
  });

  it('finds an accented, collapsed entry and projects a stable branch after a rename and reorder', () => {
    const first = parseMindElixirSource(`mindmap
  Nexenture
    Calendriers
    Ciblage
      %% id: ciblage
      Niveaux
        Droits par niveau
      Unités organisationnelles`);
    const second = parseMindElixirSource(`mindmap
  Nexenture
    Ciblage avancé
      %% id: ciblage
      Groupes
    Calendriers`);

    expect(mindMapReference('mindmap\n  %% source: overview/map-block/ciblage\n  Ciblage')).toEqual({
      pageId: 'overview', blockId: 'map-block', nodeId: 'ciblage',
    });
    expect(searchMindMap(first.nodeData, 'unites')).toMatchObject([
      { topic: 'Unités organisationnelles', parents: ['Nexenture', 'Ciblage'] },
    ]);
    expect(mindMapPath(first.nodeData, 'ciblage-1-1')?.map(node => node.topic))
      .toEqual(['Nexenture', 'Ciblage', 'Niveaux', 'Droits par niveau']);
    expect(projectMindMap(first, 'ciblage')?.nodeData.children?.map(node => node.topic))
      .toEqual(['Niveaux', 'Unités organisationnelles']);
    expect(projectMindMap(second, 'ciblage')?.nodeData)
      .toMatchObject({ topic: 'Ciblage avancé', children: [{ topic: 'Groupes' }] });
  });

  it('rejects invalid input and multiple roots', () => {
    expect(() => parseMindElixirSource('flowchart TD\n  A --> B')).toThrow();
    expect(() => parseMindElixirSource('mindmap\n  A\n  B')).toThrow();
    expect(() => parseMindElixirSource('{"topic":"A","id":"r","children":[{"topic":"B","id":"r"}]}')).toThrow();
  });
});
