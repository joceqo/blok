import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSecret } from '../auth/codes.ts';
import { indexLexicalPage } from './lexical-index.ts';
import { pageBacklinkRoutes } from './page-backlinks.ts';
import { sealPageContent } from './sealed-pages.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const envelope = { v: 1, alg: 'AES-256-GCM', iv: 'aXZpdml2aXZpdml2', ct: 'Y2hpZmZyw6k=' };
const mention = (id: string, block: string) => ({ id: block, type: 'paragraph', data: { text: [{ text: 'voir ' }, { embed: { page: { id } } }] } });

describe.skipIf(!url)('Backlinks: which pages link to this one', () => {
  const schema = 'backlinks_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
  const app = new Hono().route('/', pageBacklinkRoutes(db));
  const backlinks = async (page: string, bearer = 'reader') => {
    const response = await app.request('/api/workspaces/ws/pages/' + page + '/backlinks', { headers: { Authorization: 'Bearer ' + bearer } });
    return { status: response.status, body: response.status === 200 ? await response.json() as { backlinks: Record<string, unknown>[] } : null };
  };
  const page = (id: string, title: string, blocks: unknown[], extra: { workspace?: string; trashed?: boolean; visibility?: string; icon?: string } = {}) =>
    db.query('INSERT INTO pages(id,workspace_id,metadata,content,visibility,trashed) VALUES($1,$2,$3,$4,$5,$6)', [
      id, extra.workspace ?? 'w', { id, title }, { title, ...(extra.icon ? { icon: extra.icon } : {}), blocks },
      extra.visibility ?? 'workspace', extra.trashed ?? false,
    ]);

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES ('w','ws','Workspace'),('z','zs','Ailleurs')");
    for (const user of ['reader', 'owner']) {
      await db.query("INSERT INTO users(id,email) VALUES($1,$1||'@test')", [user]);
      await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashSecret(user), user]);
      await db.query("INSERT INTO memberships VALUES('w',$1,'member')", [user]);
    }
    await page('t', 'Budget', [mention('t', 'self')], { icon: '💶' });
    await page('a', 'Notes', [mention('t', 'a1'), { id: 'a2', type: 'paragraph', data: { text: 'rien' } }, mention('t', 'a3')]);
    await page('b', 'Index', [{ id: 'b1', type: 'page-link', data: { pageId: 't' } }], { icon: '🗂️' });
    await page('c', 'Ancienne note', [{ id: 'c1', type: 'paragraph', data: { text: 'voir <a data-blok-page-id="t">Budget</a>' } }]);
    await page('trash', 'À jeter', [mention('t', 'x1')], { trashed: true });
    await page('far', 'Autre espace', [mention('t', 'f1')], { workspace: 'z' });
    await page('hidden', 'Pas pour toi', [mention('t', 'h1')], { visibility: 'private' });
    await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('hidden','owner','full','owner')");
    await page('moi', 'Moi', [], { icon: '🪞' });
    await sealPageContent(db, 'moi', envelope, undefined, [{ block: 'm1', target: 't' }]);
  });
  afterAll(async () => {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });

  const expected = [
    { page: 'c', title: 'Ancienne note', block: 'c1', mentions: 1 },
    { page: 'b', title: 'Index', icon: '🗂️', block: 'b1', mentions: 1 },
    { page: 'moi', title: 'Moi', icon: '🪞', block: 'm1', mentions: 1 },
    { page: 'a', title: 'Notes', block: 'a1', mentions: 2 },
  ];

  it('lists mentions, page links and links a private page declared, before the pages are indexed', async () => {
    const { status, body } = await backlinks('t');

    expect(status).toBe(200);
    expect(body!.backlinks).toEqual(expected);
  });

  it('gives the same answer from the index', async () => {
    while (await indexLexicalPage(db)) { /* jusqu'à ce que tout soit indexé */ }

    expect((await backlinks('t')).body!.backlinks).toEqual(expected);
  });

  it('shows a page the reader may not read only to someone who may', async () => {
    expect((await backlinks('t', 'owner')).body!.backlinks.map((link) => link.page)).toContain('hidden');
    expect((await backlinks('t', 'reader')).body!.backlinks.map((link) => link.page)).not.toContain('hidden');
  });

  it('never gives the text around a link in a private page', async () => {
    expect(JSON.stringify((await backlinks('t')).body)).not.toMatch(/sealed|ct/);
  });

  it('needs a signed-in reader of the page', async () => {
    expect((await app.request('/api/workspaces/ws/pages/t/backlinks')).status).toBe(401);
    expect((await backlinks('hidden', 'reader')).status).toBe(403);
  });
});
