import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { lostAssets } from './lost-assets.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const schema = 'test_lost_' + randomUUID().replaceAll('-', '');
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

const page = (id: string, title: string, blocks: unknown[], extra: { trashed?: boolean; workspace?: string } = {}) =>
  db.query(
    `INSERT INTO pages(id,workspace_id,metadata,content,trashed,visibility) VALUES($1,$2,$3,$4,$5,'workspace')`,
    [id, extra.workspace ?? 'w', JSON.stringify({ title }), JSON.stringify({ blocks }), extra.trashed ?? false],
  );
const scope = { workspaceId: 'w', userId: 'u', role: 'admin' as const };

it.skipIf(!url)('finds a pasted image whose blob address died with its window, and says what it was', async () => {
  await page('workvivo', 'workvivo', [
    { id: 'h', type: 'header', data: { level: 3, text: [{ text: 'Surveys & Forms' }] } },
    { id: 'intro', type: 'paragraph', data: { text: [{ text: 'Autour : pagination des ' }, { text: 'questions', marks: { bold: true } }] } },
    { id: 'lost', type: 'image', data: {
      url: 'blob:tauri://localhost/4356', fileName: 'image.png', naturalWidth: 927, naturalHeight: 930,
      alt: 'Éditeur de sondage', caption: 'Le formulaire',
    } },
    { id: 'next', type: 'header', data: { level: 3, text: 'Pulse Surveys' } },
    { id: 'ok', type: 'image', data: { url: '/files/0123456789abcdef0123456789abcdef.png' } },
  ]);
  await db.query("INSERT INTO assets(name,workspace_id,document_id) VALUES('0123456789abcdef0123456789abcdef.png','w','workvivo')");

  const { lost } = await lostAssets(db, scope);

  expect(lost).toEqual([{
    pageId: 'workvivo', pageTitle: 'workvivo', blockId: 'lost', type: 'image', reason: 'temporary',
    url: 'blob:tauri://localhost/4356', fileName: 'image.png', alt: 'Éditeur de sondage', caption: 'Le formulaire',
    size: '927×930', section: 'Surveys & Forms', before: 'Autour : pagination des questions', after: 'Pulse Surveys',
  }]);
});

it.skipIf(!url)('names a server file this workspace never stored, and the toggle it sits in', async () => {
  await db.query('DELETE FROM assets');
  await db.query('DELETE FROM pages');
  await page('prefs', 'Préférences', [
    { id: 't', type: 'toggle', data: { text: 'Voir le geste · Ne pas déranger' } },
    { id: 'v', type: 'video', parent: 't', data: { url: 'http://127.0.0.1:51395/files/fedcba9876543210fedcba9876543210.mp4', fileName: 'dnd.mp4' } },
    { id: 'gone', type: 'file', data: { url: 'file:///Users/someone/brief.pdf', name: 'brief.pdf' } },
  ]);

  const { lost } = await lostAssets(db, scope);

  expect(lost.map(({ blockId, reason, fileName, parent }) => ({ blockId, reason, fileName, parent }))).toEqual([
    { blockId: 'v', reason: 'unregistered', fileName: 'dnd.mp4', parent: 'Voir le geste · Ne pas déranger' },
    { blockId: 'gone', reason: 'temporary', fileName: 'brief.pdf', parent: undefined },
  ]);
});

it.skipIf(!url)('takes the words around a run of pasted images from the text, not from the next image\'s file name', async () => {
  await db.query('DELETE FROM pages');
  await page('staffbase', 'staffbase', [
    { id: 'p', type: 'paragraph', data: { text: 'Consulté le 23 novembre 2026.' } },
    { id: 'a', type: 'image', data: { url: 'blob:tauri://localhost/a', fileName: 'image.png' } },
    { id: 'b', type: 'image', data: { url: 'blob:tauri://localhost/b', fileName: 'image.png' } },
  ]);

  const { lost } = await lostAssets(db, scope);

  expect(lost.map(({ blockId, before, after }) => ({ blockId, before, after }))).toEqual([
    { blockId: 'a', before: 'Consulté le 23 novembre 2026.', after: undefined },
    { blockId: 'b', before: 'Consulté le 23 novembre 2026.', after: undefined },
  ]);
});

it.skipIf(!url)('leaves alone external images, the trash and another workspace', async () => {
  await db.query('DELETE FROM pages');
  await page('links', 'Liens', [
    { id: 'ext', type: 'image', data: { url: 'https://example.com/a.png' } },
    { id: 'bm', type: 'bookmark', data: { url: 'https://example.com', image: 'https://example.com/og.png' } },
    { id: 'inline', type: 'image', data: { url: 'data:image/png;base64,AAAA' } },
  ]);
  await page('bin', 'Corbeille', [{ id: 'x', type: 'image', data: { url: 'blob:tauri://localhost/1' } }], { trashed: true });
  await page('elsewhere', 'Ailleurs', [{ id: 'y', type: 'image', data: { url: 'blob:tauri://localhost/2' } }], { workspace: 'other' });

  expect((await lostAssets(db, scope)).lost).toEqual([]);
});
