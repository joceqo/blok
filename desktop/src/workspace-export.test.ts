import { afterEach, describe, expect, it, vi } from 'vitest';
import { readZip } from '../../src/tools/file/zip/read-zip';
import { exportWorkspace, type ExportOptions } from './workspace-export';
import { workspaceRepository } from './workspace-repository';
import { initialWorkspace } from './workspace-registry';

describe('workspace ZIP export', () => {
  afterEach(() => vi.unstubAllGlobals());
  const settings: ExportOptions = {
    format: 'md',
    views: 'current',
    folders: true,
    attachments: true,
    privatePages: false,
  };
  async function contents(settings: ExportOptions) {
    // jsdom's TextEncoder returns Node bytes from a different JavaScript realm.
    vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor);
    const repo = workspaceRepository(initialWorkspace);
    const blob = await exportWorkspace(repo, settings, new AbortController().signal);
    const zip = readZip(await blob.arrayBuffer());
    const texts = new Map<string, string>();
    for (const entry of zip.entries)
      texts.set(entry.name, new TextDecoder().decode(await zip.read(entry)));
    return texts;
  }

  it('exports text without fetching media and identifies a refused attachment in a full export', async () => {
    vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor);
    const failedFetch = vi.fn(async () => new Response(null, { status: 503, headers: { 'X-Request-Id': 'a'.repeat(32) } }));
    vi.stubGlobal('fetch', failedFetch);
    const repo = {
      ref: { kind: 'remote' as const, id: 'remote', name: 'Test', server: 'https://blok.example', workspaceId: 'w', accountId: 'a' },
      loadExportIndex: async () => ({ activeId: 'p', pages: [{ id: 'p', title: 'Budget', parentId: null }] }),
      readExportPage: async () => ({ blocks: [
        { id: 'text', type: 'paragraph', data: { text: 'Saved budget' } },
        { id: 'image', type: 'image', data: { url: '/files/example.png' } },
      ] }),
      assetUrl: async () => 'https://blok.example/files/example.png?grant=private',
    };
    const signal = new AbortController().signal;
    const blob = await exportWorkspace(repo, { ...settings, privatePages: true, attachments: false }, signal);
    const zip = readZip(await blob.arrayBuffer());
    expect(new TextDecoder().decode(await zip.read(zip.entries[0]))).toContain('Saved budget');
    expect(failedFetch).not.toHaveBeenCalled();
    const full = exportWorkspace(repo, { ...settings, privatePages: true }, signal);
    await expect(full).rejects.toThrow(/Budget.*\(p\).*\/files\/example.png.*503/);
    await expect(full).rejects.toThrow('a'.repeat(32));
    await expect(full).rejects.not.toThrow(/grant=/);
  });

  it('preserves imported CSV values and only includes rows and row bodies in the selected views', async () => {
    const repo = workspaceRepository(initialWorkspace);
    const {
      pages: [root],
    } = await repo.loadIndex();
    const id = await repo.importMarkdown(
      crypto.randomUUID(),
      'Budget.csv',
      'Name,Amount\nCoffee,14\nTea,7',
    );
    const doc = JSON.parse((await repo.readPage(id))!);
    const [database, coffee, tea] = doc.blocks;
    const all = database.data.views[0];
    database.data.views.push({
      ...all,
      id: 'filtered',
      name: 'Coffee only',
      filters: [
        {
          propertyId: database.data.schema[0].id,
          operator: 'equals',
          value: 'Coffee',
        },
      ],
    });
    database.data.activeViewId = 'filtered';
    for (const [row, text] of [
      [coffee, 'Coffee notes'],
      [tea, 'Tea notes'],
    ]) {
      row.content = [row.id + '-body'];
      doc.blocks.push({ id: row.content[0], parent: row.id, type: 'paragraph', data: { text } });
    }
    await repo.writePage(id, JSON.stringify(doc));
    await repo.saveIndex({
      activeId: root.id,
      pages: [
        root,
        { id, title: 'Budget', parentId: root.id },
        { id: 'private', title: 'Secret', parentId: null, initialVisibility: 'private' },
        { id: 'child', title: 'Child', parentId: 'private' },
      ],
    });
    const current = await contents(settings);
    expect(
      [...current.keys()].some((name) => name.includes('/') && name.endsWith('Budget.md')),
    ).toBe(true);
    expect([...current.keys()].filter((name) => name.endsWith('.csv'))).toHaveLength(1);
    const text = [...current.values()].join('\n');
    expect(text).toContain('Coffee,14');
    expect(text).toContain('Coffee notes');
    expect(text).not.toMatch(/Tea|Secret|Child/);

    const complete = await contents({
      ...settings,
      format: 'html',
      views: 'all',
      folders: false,
      privatePages: true,
    });
    expect([...complete.keys()].filter((name) => name.endsWith('.csv'))).toHaveLength(2);
    expect(complete.has('4-Child.html')).toBe(true);
    expect([...complete.values()].join('\n')).toContain('Tea notes');
  });
});
