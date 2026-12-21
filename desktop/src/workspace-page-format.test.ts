import { beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceRepository } from './workspace-repository';
import { createLocalWorkspace } from './workspace-registry';

function nativeStore() {
  const files = new Map<string, string>();
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    const name = `${String(args?.name)}.${String(args?.extension ?? 'json')}`;
    if (command === 'save_workspace_file') { files.set(name, String(args?.data)); return undefined; }
    if (command === 'load_workspace_file') return files.get(name) ?? null;
    return undefined;
  });
  Reflect.set(window, '__TAURI_INTERNALS__', { invoke });
  return files;
}

beforeEach(() => { vi.clearAllMocks(); Reflect.deleteProperty(window, '__TAURI_INTERNALS__'); });

describe('a page on disk', () => {
  // Tout l'interet du coffre : ouvrir le fichier et lire la page.
  it('is written as markdown a person can read', async () => {
    const files = nativeStore();
    const repository = workspaceRepository(createLocalWorkspace('Essai'));
    await repository.writePage('p1', JSON.stringify({
      title: 'Ma page',
      blocks: [{ id: 'b1', type: 'header', data: { text: [{ text: 'Un titre' }], level: 2 } }],
    }));
    const written = [...files.entries()].find(([name]) => name.endsWith('.md'))?.[1] ?? '';
    expect(written).toContain('## Un titre');
    expect(written).toContain('title: Ma page');
  });

  it('comes back as the document it was', async () => {
    nativeStore();
    const repository = workspaceRepository(createLocalWorkspace('Essai'));
    const blocks = [{ id: 'b1', type: 'database', data: { schema: { columns: [] } } }];
    await repository.writePage('p1', JSON.stringify({ title: 'Base', blocks }));
    const read = JSON.parse((await repository.readPage('p1')) ?? 'null') as { title: string; blocks: unknown[] };
    expect(read.title).toBe('Base');
    expect(read.blocks).toEqual(blocks);
  });

  // Les pages d'avant la migration ne doivent pas devenir illisibles.
  it('still reads a page written before the format changed', async () => {
    const files = nativeStore();
    const repository = workspaceRepository(createLocalWorkspace('Essai'));
    files.set('ancienne.json', JSON.stringify({ title: 'Avant', blocks: [] }));
    const read = JSON.parse((await repository.readPage('ancienne')) ?? 'null') as { title: string };
    expect(read.title).toBe('Avant');
  });

  // Refuser d'ecrire ce qui ne se lit pas perdrait la page pour de bon.
  it('keeps what it cannot read as a document, rather than dropping it', async () => {
    const files = nativeStore();
    const repository = workspaceRepository(createLocalWorkspace('Essai'));
    await repository.writePage('bizarre', 'pas du json');
    expect(files.get('bizarre.json')).toBe('pas du json');
  });
});
