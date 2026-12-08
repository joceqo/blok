import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { readableAssets } from './workspace-assets.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const schema = 'test_assets_' + randomUUID().replaceAll('-', '');
const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });

beforeAll(async () => {
  if (!url) return;
  await db.query('CREATE SCHEMA ' + schema);
  await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
  await db.query("INSERT INTO workspaces(id,slug,name) VALUES('w','demo','Demo'),('other','other','Other')");
  await db.query("INSERT INTO users(id,email) VALUES('u','u@example.com')");
});
afterAll(async () => {
  if (url) await db.query('DROP SCHEMA ' + schema + ' CASCADE');
  await db.end();
});

const page = (id: string, title: string, blocks: unknown[], extra: { trashed?: boolean; workspace?: string; edited?: string } = {}) =>
  db.query(
    `INSERT INTO pages(id,workspace_id,metadata,content,trashed,visibility,activity_edited_at)
     VALUES($1,$2,$3,$4,$5,'workspace',$6)`,
    [id, extra.workspace ?? 'w', JSON.stringify({ title }), JSON.stringify({ blocks }), extra.trashed ?? false, extra.edited ?? null],
  );

it.skipIf(!url)('lists every image, video, file and link of the pages a member can read, with the page each came from', async () => {
  await page('moodboard', 'Moodboard', [
    { id: 'p1', type: 'paragraph', data: { text: 'Inspiration' } },
    { id: 'img', type: 'image', data: { url: 'http://127.0.0.1:1/files/a.png', caption: 'Hero' } },
    { id: 'bm', type: 'bookmark', data: {
      url: 'https://superolly.app/fr.html', title: 'Olly', description: 'Montage', image: 'https://superolly.app/og.jpg',
      favicon: 'https://superolly.app/icon.webp', domain: 'superolly.app',
    } },
  ], { edited: '2026-12-08T10:00:00Z' });
  await page('notes', 'Notes', [
    { id: 'vid', type: 'video', data: { url: 'http://127.0.0.1:1/files/b.mp4' } },
    { id: 'doc', type: 'file', data: { url: 'http://127.0.0.1:1/files/c.pdf', name: 'brief.pdf', mimeType: 'application/pdf', size: 1200 } },
  ], { edited: '2026-12-07T10:00:00Z' });

  const assets = await readableAssets(db, { workspaceId: 'w', userId: 'u', role: 'admin' });

  expect(assets).toEqual([
    { pageId: 'moodboard', pageTitle: 'Moodboard', blockId: 'img', type: 'image', url: 'http://127.0.0.1:1/files/a.png', caption: 'Hero' },
    {
      pageId: 'moodboard', pageTitle: 'Moodboard', blockId: 'bm', type: 'bookmark', url: 'https://superolly.app/fr.html',
      title: 'Olly', description: 'Montage', image: 'https://superolly.app/og.jpg', favicon: 'https://superolly.app/icon.webp', domain: 'superolly.app',
    },
    { pageId: 'notes', pageTitle: 'Notes', blockId: 'vid', type: 'video', url: 'http://127.0.0.1:1/files/b.mp4' },
    { pageId: 'notes', pageTitle: 'Notes', blockId: 'doc', type: 'file', url: 'http://127.0.0.1:1/files/c.pdf', title: 'brief.pdf', mimeType: 'application/pdf' },
  ]);
});

it.skipIf(!url)('leaves out the trash, another workspace, a block with no URL and an inline data URL', async () => {
  await db.query("DELETE FROM pages");
  await page('kept', 'Kept', [
    { id: 'ok', type: 'image', data: { url: 'http://127.0.0.1:1/files/ok.png' } },
    { id: 'empty', type: 'image', data: { url: '' } },
    // A pasted image saved inline weighs megabytes: the list would carry every byte of it.
    { id: 'inline', type: 'image', data: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
  ]);
  await page('binned', 'Binned', [{ id: 'gone', type: 'image', data: { url: 'http://127.0.0.1:1/files/gone.png' } }], { trashed: true });
  await page('elsewhere', 'Elsewhere', [{ id: 'foreign', type: 'image', data: { url: 'http://127.0.0.1:1/files/x.png' } }], { workspace: 'other' });

  const assets = await readableAssets(db, { workspaceId: 'w', userId: 'u', role: 'admin' });

  expect(assets.map((asset) => asset.blockId)).toEqual(['ok']);
});
