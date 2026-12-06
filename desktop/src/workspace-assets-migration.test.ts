import { describe, expect, it, vi } from 'vitest';
import { migrateWorkspaceAssets, rewriteDataUrls } from './workspace-assets-migration';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const other = 'data:image/gif;base64,R0lGODlh';
const store = () => Promise.resolve('blok-asset:' + 'a'.repeat(64) + '.png');

describe('rewriteDataUrls', () => {
  // Une image vit dans le bloc, une couverture dans l'en-tête, une icône
  // ailleurs encore : la migration ne peut pas connaître chaque forme.
  it('reaches a picture wherever it sits', async () => {
    const document = { title: 'A', blocks: [{ data: { file: { url: png } } }] };
    const result = await rewriteDataUrls(document, store);
    expect(result.value.blocks[0].data.file.url).toBe('blok-asset:' + 'a'.repeat(64) + '.png');
    expect(result.moved).toBe(1);
  });

  it('reaches through arrays and nesting', async () => {
    const document = { a: [[{ b: { c: [png] } }]] };
    const result = await rewriteDataUrls(document, store);
    expect(JSON.stringify(result.value)).not.toContain('base64');
    expect(result.moved).toBe(1);
  });

  it('counts every picture it moved', async () => {
    const result = await rewriteDataUrls({ one: png, two: other }, store);
    expect(result.moved).toBe(2);
  });

  // Le texte d'une page ne doit pas bouger d'un caractère.
  it('leaves everything that is not a data url alone', async () => {
    const document = { title: 'data:image is written here', url: 'https://example.test/a.png', n: 1, ok: true, nothing: null };
    const result = await rewriteDataUrls(document, store);
    expect(result.value).toEqual(document);
    expect(result.moved).toBe(0);
  });

  // Un disque plein rend la data URL : le document doit rester affichable,
  // et la migration ne doit pas compter une image qu'elle n'a pas rangée.
  it('keeps the picture and counts nothing when the write fails', async () => {
    const result = await rewriteDataUrls({ url: png }, (value) => Promise.resolve(value));
    expect(result.value).toEqual({ url: png });
    expect(result.moved).toBe(0);
  });

  // Deux pages qui portent la même image ne doivent pas l'écrire deux fois.
  it('asks the store once per distinct picture', async () => {
    const asked = vi.fn(store);
    await rewriteDataUrls({ a: png, b: png, c: other }, asked);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('gives back a document that can still be saved as json', async () => {
    const result = await rewriteDataUrls({ blocks: [{ url: png }] }, store);
    expect(() => JSON.stringify(result.value)).not.toThrow();
  });

  it('does not touch the document it was given', async () => {
    const document = { url: png };
    await rewriteDataUrls(document, store);
    expect(document.url).toBe(png);
  });
});


function workspace(documents: Record<string, string>) {
  const files = { ...documents };
  const written: string[] = [];
  return {
    files,
    written,
    deps: {
      pageIds: () => Promise.resolve(Object.keys(documents).filter((id) => id !== 'migrated')),
      read: (id: string) => Promise.resolve(files[id] ?? null),
      write: (id: string, data: string) => { files[id] = data; written.push(id); return Promise.resolve(); },
      store,
    },
  };
}

describe('migrateWorkspaceAssets', () => {
  it('moves the pictures of every page out of its json', async () => {
    const space = workspace({ p1: JSON.stringify({ blocks: [{ url: png }] }) });
    const report = await migrateWorkspaceAssets(space.deps);
    expect(space.files.p1).not.toContain('base64');
    expect(report).toEqual({ pages: 1, moved: 1 });
  });

  // Reecrire une page intacte la ferait apparaitre dans un commit git sans
  // qu'une ligne ait change.
  it('never rewrites a page that holds no picture', async () => {
    const space = workspace({ p1: JSON.stringify({ blocks: [{ text: 'hello' }] }) });
    await migrateWorkspaceAssets(space.deps);
    expect(space.written).toEqual([]);
  });

  // Une page illisible ne doit pas arreter la migration des autres.
  it('carries on past a page it cannot read', async () => {
    const space = workspace({ bad: 'not json', good: JSON.stringify({ url: png }) });
    const report = await migrateWorkspaceAssets(space.deps);
    expect(report.moved).toBe(1);
    expect(space.files.good).not.toContain('base64');
  });

  it('reports nothing to do on a workspace that has no picture', async () => {
    const space = workspace({ p1: JSON.stringify({ text: 'a' }) });
    expect(await migrateWorkspaceAssets(space.deps)).toEqual({ pages: 0, moved: 0 });
  });
});
