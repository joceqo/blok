import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Doc, Map as YMap, applyUpdate, encodeStateAsUpdate } from 'yjs';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { inspectJournal } from '../journal/inspect.ts';
import { envelope, exportPage, matchesProjection, restorePage, seedUpdate } from './page-document.ts';
import { initializePage, newBaseline, pageDirectory } from './page-seed.ts';
import { preparePageStorage } from './page-storage.ts';

const secret = 'x'.repeat(40);
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'blok-page-seed-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

function remote(response: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(response)),
  );
  return preparePageStorage(root, 'page', 'http://localhost:8080', secret);
}

it('round-trips editor metadata, paragraph text and snapshot envelope fields', () => {
  const snapshot = {
    title: 'Document',
    time: 777,
    blocks: [{ id: 'b', type: 'paragraph', data: { text: 'actual text' } }],
  };
  const doc = new Doc();
  try {
    applyUpdate(doc, seedUpdate(snapshot));
    expect(exportPage(doc, envelope(snapshot))).toEqual({
      ...snapshot,
      blocks: [{ id: 'b', type: 'paragraph', data: { text: [{ text: 'actual text' }] } }],
    });
    doc.getMap('unknown').set('key', 'value');
    expect(() => exportPage(doc, {})).toThrow(/Unprojectable Yjs root/);
  } finally {
    doc.destroy();
  }
});

it('reattaches a journal with tracked host values and keeps them outside the page JSON', async () => {
  const page = { title: 'Sprints', blocks: [] };
  const original = new Doc();
  const recovered = new Doc();
  try {
    applyUpdate(original, seedUpdate(page));
    original.getMap('values').set('title', 'Tracked title');
    const baseline = newBaseline(encodeStateAsUpdate(original));
    const lineage = baseline.lineage.toString('hex');
    await initializePage(root, 'page', baseline, '{}', async () => {});
    // An existing Go journal has no Node projection anchor on its first open.
    await rm(join(pageDirectory(root, 'page'), 'node-projection.json'));
    const storage = await remote(JSON.stringify({ version: '4', lineage, sequence: '0', data: page }));
    await inspectJournal(storage.directory, frame => applyUpdate(recovered, frame.update));
    await storage.attach(recovered, lineage, 0n);
    expect(storage.validate(recovered)).toEqual(page);
    expect(recovered.getMap('values').get('title')).toBe('Tracked title');
    applyUpdate(recovered, restorePage(recovered, { ...page, title: 'Restored page title' }));
    expect(storage.validate(recovered).title).toBe('Restored page title');
    expect(recovered.getMap('values').get('title')).toBe('Tracked title');
  } finally {
    original.destroy();
    recovered.destroy();
  }
});

it('projects legacy undefined block data like Go while leaving the journal intact', async () => {
  const grouped = { id: 'board', groupBy: 'status' };
  const ungrouped = { id: 'table', nested: { label: null }, order: [null, 'second'] };
  const page = { blocks: [{ id: 'db', type: 'database', data: { views: [grouped, ungrouped] } }] };
  const doc = new Doc();
  try {
    applyUpdate(doc, seedUpdate(page));
    const block = doc.getMap<YMap<unknown>>('blocks').get('db')!;
    const data = block.get('data') as YMap<unknown>;
    // Older writers could store an explicit undefined in a Y.Map or in an atomic object.
    const views = data.get('views') as YMap<unknown>;
    const rows = views.get('__rows') as YMap<YMap<unknown>>;
    const table = rows.get('table')!;
    table.set('groupBy', undefined);
    table.set('nested', { label: null, missing: undefined });
    table.set('order', [undefined, 'second']);
    const baseline = newBaseline(encodeStateAsUpdate(doc));
    const lineage = baseline.lineage.toString('hex');
    await initializePage(root, 'page', baseline, '{}', async () => {});
    await rm(join(pageDirectory(root, 'page'), 'node-projection.json'));
    const storage = await remote(JSON.stringify({ version: '130', lineage, sequence: '0', data: page }));
    await storage.attach(doc, lineage, 0n);
    expect(storage.validate(doc)).toStrictEqual(page);
    expect(table.has('groupBy')).toBe(true);
    table.set('groupBy', Infinity);
    expect(() => storage.validate(doc)).toThrow(/groupBy: number\(Infinity\)/);
  } finally {
    doc.destroy();
  }
});

/**
 * The refusal reaches a human through one `console.warn` on the export path,
 * so naming only the rule leaves nothing to act on: a document has hundreds of
 * fields and `undefined` is invisible once `JSON.stringify` has run. The path
 * is what turns the log into a fix.
 */
it('names the path and the kind of a value the projection cannot represent', () => {
  const doc = new Doc();
  try {
    applyUpdate(doc, seedUpdate({ blocks: [{ id: 'b', type: 'paragraph', data: { text: 'x' } }] }));

    // The JSON envelope is supplied by the host and must already be representable.
    expect(() => exportPage(doc, { views: [{ id: 'v', groupBy: undefined }] }))
      .toThrow(/\$\.views\[0\]\.groupBy: undefined/);
  } finally {
    doc.destroy();
  }
});

it('answers rich text as segments, and only where the schema says the field is rich', () => {
  const doc = new Doc();
  try {
    applyUpdate(doc, seedUpdate({ blocks: [
      { id: 'a', type: 'toggle', data: { text: 'A' }, content: ['a1'] },
      { id: 'a1', type: 'paragraph', parent: 'a', data: { text: '<b>A1</b>' } },
      { id: 'c', type: 'custom', data: { text: '<b>C</b>' } },
    ] }));
    expect(exportPage(doc, {}).blocks).toEqual([
      { id: 'a', type: 'toggle', data: { text: [{ text: 'A' }] }, content: ['a1'] },
      { id: 'a1', type: 'paragraph', parent: 'a', data: { text: [{ text: 'A1', marks: { bold: true } }] } },
      { id: 'c', type: 'custom', data: { text: '<b>C</b>' } },
    ]);
  } finally {
    doc.destroy();
  }
});

it('attaches an existing welcome page, publishes its canonical markup and reopens the same journal', async () => {
  const legacy = {
    title: 'Bienvenue sur Blok',
    blocks: [{
      id: 'welcome-legacy-slash', type: 'list', data: {
        text: 'Cliquez n’importe où ci-dessous et <b>tapez</b> <code>/</code> pour voir ce que vous pouvez créer',
        style: 'checklist', checked: false,
      },
    }],
  };
  const projected = {
    title: 'Bienvenue sur Blok',
    blocks: [{
      id: 'welcome-legacy-slash', type: 'list', data: {
        text: [
          { text: 'Cliquez n’importe où ci-dessous et ' },
          { text: 'tapez', marks: { bold: true } },
          { text: ' ' },
          { text: '/', marks: { code: true } },
          { text: ' pour voir ce que vous pouvez créer' },
        ],
        style: 'checklist', checked: false,
      },
    }],
  };
  let remoteData = { version: '4', lineage: null as string | null, sequence: null as string | null, data: legacy };
  const put = vi.fn((request: RequestInit) => {
    const headers = new Headers(request.headers);
    expect(headers.get('Blok-Doc-Version')).toBe('4');
    remoteData = {
      version: '5', lineage: headers.get('Blok-Doc-Lineage'), sequence: headers.get('Blok-Doc-Sequence'),
      data: JSON.parse(String(request.body)),
    };
    return Response.json({ version: '5' });
  });
  vi.stubGlobal('fetch', vi.fn(async (_: URL, request: RequestInit) =>
    request.method === 'PUT' ? put(request) : Response.json(remoteData)));
  const open = () => preparePageStorage(root, 'page', 'http://localhost:8080', secret);
  const doc = new Doc();
  try {
    const storage = await open();
    const journal = await inspectJournal(storage.directory, frame => applyUpdate(doc, frame.update));
    expect(journal.integrity).toBe('ok');
    const lineage = journal.manifest!.lineage;
    await storage.attach(doc, lineage, 0n);
    expect(remoteData.data).toEqual(projected);
    const reopened = await open();
    await reopened.attach(doc, lineage, 0n);
    expect(put).toHaveBeenCalledTimes(1);
    applyUpdate(doc, restorePage(doc, legacy));
    expect(reopened.validate(doc)).toEqual(remoteData.data);
  } finally {
    doc.destroy();
  }
});

// Go refuses both with one message (`objectEntries`, where `_ = present`
// marks absent and null as the same case); the Node host used to let a
// TypeError out of the serializer instead, which a room reports as a 503.
it('names the block when its data is missing or null, instead of letting a TypeError out', () => {
  for (const block of [{ id: 'b', type: 'paragraph' }, { id: 'b', type: 'paragraph', data: null }]) {
    expect(() => seedUpdate({ blocks: [block] })).toThrow(/block "b" data is null/);
    expect(() => seedUpdate({ blocks: [block] })).not.toThrow(TypeError);
  }
  // The witness: an EMPTY data object is not a missing one, and still seeds.
  expect(() => seedUpdate({ blocks: [{ id: 'b', type: 'widget', data: {} }] })).not.toThrow();
});

it('keeps lossy markup, changed content and non-rich fields subject to exact round-trip checks', () => {
  const page = (type: string, text: string) => ({ blocks: [{ id: 'b', type, data: { text } }] });
  for (const text of ['<b class="color">a</b>', '<b>a<!--saved--></b>', '<b>a', '<b>a</b>\0']) {
    expect(() => seedUpdate(page('paragraph', text))).toThrow(/without loss/);
  }
  const original = page('paragraph', '<b>a</b>');
  expect(matchesProjection(page('paragraph', '<strong>b</strong>'), original)).toBe(false);
  expect(matchesProjection(page('paragraph', 'a'), original)).toBe(false);
  expect(matchesProjection(page('paragraph', '<strong>a</strong>'), { ...original, title: 'lost' })).toBe(false);
  expect(matchesProjection(page('custom', '<strong>a</strong>'), page('custom', '<b>a</b>'))).toBe(false);
});

it('refuses lossy JSON and a missing journal for a known lineage', async () => {
  await expect(
    remote('{"version":"4","lineage":null,"sequence":null,"data":{"blocks":[],"n":9007199254740993}}'),
  ).rejects.toThrow(/Unrepresentable JSON number/);
  await expect(
    remote(JSON.stringify({ version: '4', lineage: 'a'.repeat(32), sequence: '9', data: { blocks: [] } })),
  ).rejects.toThrow(/matching journal/);
  expect(() => seedUpdate({ blocks: [{ type: 'paragraph', data: { text: 'missing ID' } }] })).toThrow();
});

it('keeps an unreadable legacy Go working set untouched', async () => {
  const workingSet = pageDirectory(root, 'page').slice(0, -'.journal'.length);
  await writeFile(workingSet, 'old Go working set');
  await expect(remote('{"version":"0","lineage":null,"sequence":null,"data":null}')).rejects.toThrow(
    /Go working-set header/,
  );
  expect(await readFile(workingSet, 'utf8')).toBe('old Go working set');
});
