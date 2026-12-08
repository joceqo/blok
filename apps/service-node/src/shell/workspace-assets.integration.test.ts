import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { linkPreview, readableAssets } from './workspace-assets.ts';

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

it.skipIf(!url)('lists each link written in the text once, named by its words, with the preview already fetched for it', async () => {
  await db.query('DELETE FROM pages');
  await db.query('DELETE FROM link_previews');
  const link = (text: string, href: string) => ({ text, marks: { link: { href, target: '_blank' } } });
  await page('eagle', 'Eagle', [
    { id: 'p1', type: 'paragraph', data: { text: [{ text: 'Voir le ' }, link('Dépôt Momento', 'https://github.com/Seaony/Momento'), { text: '.' }] } },
    { id: 'l1', type: 'list', data: { text: [link('Site d’Eagle', 'https://en.eagle.cool/'), { text: ', ' }, link('mail', 'mailto:a@b.c')] } },
  ], { edited: '2026-12-08T10:00:00Z' });
  await page('older', 'Older', [
    { id: 'p2', type: 'paragraph', data: { text: [link('Momento encore', 'https://github.com/Seaony/Momento')] } },
  ], { edited: '2026-12-01T10:00:00Z' });
  await db.query(`INSERT INTO link_previews(url,ok,title,image,domain,fetched_at)
    VALUES('https://en.eagle.cool/',true,'Eagle — organize','https://en.eagle.cool/og.png','en.eagle.cool',now())`);

  const assets = await readableAssets(db, { workspaceId: 'w', userId: 'u', role: 'admin' });

  expect(assets).toEqual([
    { pageId: 'eagle', pageTitle: 'Eagle', blockId: 'p1', type: 'link', url: 'https://github.com/Seaony/Momento', title: 'Dépôt Momento', domain: 'github.com' },
    {
      pageId: 'eagle', pageTitle: 'Eagle', blockId: 'l1', type: 'link', url: 'https://en.eagle.cool/',
      title: 'Site d’Eagle', description: undefined, image: 'https://en.eagle.cool/og.png', domain: 'en.eagle.cool',
    },
  ].map((asset) => Object.fromEntries(Object.entries(asset).filter(([, value]) => value !== undefined))));
});

it.skipIf(!url)('fetches a link preview once, then serves it from the cache, and remembers a site that gave none', async () => {
  await db.query('DELETE FROM link_previews');
  const fetchPreview = vi.fn(async (link: string) => link.includes('eagle')
    ? { title: 'Eagle', image: 'https://en.eagle.cool/og.png', domain: 'en.eagle.cool' }
    : null);

  expect(await linkPreview(db, 'https://en.eagle.cool/', fetchPreview)).toEqual({ title: 'Eagle', image: 'https://en.eagle.cool/og.png', domain: 'en.eagle.cool' });
  expect(await linkPreview(db, 'https://en.eagle.cool/', fetchPreview)).toEqual({ title: 'Eagle', image: 'https://en.eagle.cool/og.png', domain: 'en.eagle.cool' });
  expect(await linkPreview(db, 'https://blocked.example/', fetchPreview)).toEqual({});
  expect(await linkPreview(db, 'https://blocked.example/', fetchPreview)).toEqual({});

  expect(fetchPreview).toHaveBeenCalledTimes(2);
});
