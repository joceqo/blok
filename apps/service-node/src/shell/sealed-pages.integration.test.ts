import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageSearchText } from './page-search-text.ts';
import { saveProjection } from './projection.ts';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { sealPageContent, sealedPageRoutes, UnlockedPages } from './sealed-pages.ts';
import { mcpBackend } from './hosted-mcp.ts';
import { registerIndexWrite } from './index-write.ts';
import { hashSecret } from '../auth/codes.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const envelope = { v: 1, alg: 'AES-256-GCM', iv: 'aXZpdml2aXZpdml2', ct: 'Y2hpZmZyw6k=' };
const plain = JSON.stringify({
  title: 'Santé et rendez-vous',
  icon: '🩺',
  blocks: [{ id: 'b', type: 'paragraph', data: { text: 'Cardiologue jeudi' } }],
});

describe.skipIf(!url)('Sealed private pages', () => {
  const schema = 'sealed_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
  const row = async (id: string) =>
    (await db.query<{ content: unknown; metadata: Record<string, unknown>; text: string | null }>(
      `SELECT content, metadata, ${pageSearchText} AS text FROM pages p WHERE p.id=$1`, [id],
    )).rows[0]!;

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES ('w','ws','Workspace')");
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content) VALUES ('p','w','{}',$1),('q','w','{}',$1)", [plain]);
  });
  afterAll(async () => {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });

  it('replaces the content with its envelope, and keeps the title and icon the sidebar shows', async () => {
    await db.query(`UPDATE pages SET metadata='{"title":"Santé et rendez-vous","icon":"🩺"}' WHERE id='p'`);
    expect(await sealPageContent(db, 'p', envelope)).toBe(true);
    const sealed = await row('p');

    expect(sealed.content).toEqual({ sealed: envelope });
    expect(sealed.metadata).toMatchObject({ title: 'Santé et rendez-vous', icon: '🩺', sealed: true });
    expect(JSON.stringify(sealed.content)).not.toMatch(/Cardiologue/);
  });

  it('gives search nothing to read in a sealed page', async () => {
    expect((await row('p')).text ?? '').not.toMatch(/Santé|Cardiologue/);
  });

  it('never lets a room projection overwrite a sealed page', async () => {
    // The current version: only the seal, not a stale head, may refuse the write.
    const { rows } = await db.query<{ version: string }>("SELECT version::text FROM pages WHERE id='p'");
    const head = { version: rows[0]!.version, lineage: null, sequence: null };

    expect(await saveProjection(db, 'p', '{"title":"","blocks":[]}', head)).toBeUndefined();
    expect((await row('p')).content).toEqual({ sealed: envelope });
  });

  it('drops the search index and embedded chunks of the plain page at once', async () => {
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content) VALUES ('r','w','{}',$1)", [plain]);
    await db.query("INSERT INTO page_lexical_blocks(page_id,block_id,body,words) VALUES ('r','b','Cardiologue jeudi',to_tsvector('simple','Cardiologue'))");
    await db.query('CREATE TABLE IF NOT EXISTS page_chunks(page_id text, text text)');
    await db.query("INSERT INTO page_chunks(page_id,text) VALUES ('r','Cardiologue jeudi')");

    await sealPageContent(db, 'r', envelope);

    expect((await db.query("SELECT 1 FROM page_lexical_blocks WHERE page_id='r'")).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM page_chunks WHERE page_id='r'")).rowCount).toBe(0);
  });

  it('refuses anything that is not an envelope', async () => {
    await expect(sealPageContent(db, 'q', { blocks: [] })).rejects.toThrow();
    expect((await row('q')).metadata).not.toHaveProperty('sealed');
  });
});

describe.skipIf(!url)('Sealed pages through MCP', () => {
  const schema = 'sealedmcp_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
  const principal = 'mcp:' + hashSecret('robot');
  let clock = 0;
  const unlocked = new UnlockedPages(() => clock);
  const backend = () => mcpBackend(db, 'http://127.0.0.1:17777', unlocked);
  const read = async (page: string) => {
    const result = await backend().call(principal, 'blok_read_private', { page });
    return { isError: Boolean(result.isError), text: result.content[0]!.text };
  };

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES ('w','ws','Workspace')");
    await db.query("INSERT INTO users(id,email) VALUES('author','author@test')");
    await db.query("INSERT INTO memberships VALUES('w','author','member')");
    await db.query("INSERT INTO mcp_tokens(id,user_id,label,expires_at) VALUES($1,'author','test',now()+interval '1 hour')", [hashSecret('robot')]);
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('s','w','{}',$1,'workspace'),('open','w','{}',$1,'workspace')", [plain]);
    await sealPageContent(db, 's', envelope);
  });
  afterAll(async () => {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });

  it('never opens a sealed page in the editor engine, read or write', async () => {
    expect(await backend().authorize(principal, 's', false)).toBe(false);
    expect(await backend().authorize(principal, 's', true)).toBe(false);
    expect(await backend().authorize(principal, 'open', false)).toBe(true);
  });

  it('says a locked page is locked, without its content', async () => {
    const answer = await read('s');

    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/locked.*blok_request_unlock/);
  });

  it('reads a page the app unlocked, until it expires', async () => {
    unlocked.put('s', { title: 'Santé et rendez-vous', blocks: [] }, 60_000);
    expect(JSON.parse((await read('s')).text)).toMatchObject({ title: 'Santé et rendez-vous' });

    clock += 60_001;
    expect((await read('s')).isError).toBe(true);
  });

  it('forgets a page the app locked again', async () => {
    unlocked.put('s', { title: 'Santé et rendez-vous', blocks: [] }, 60_000);
    unlocked.drop('s');

    expect((await read('s')).isError).toBe(true);
  });

  it('serves nothing for a page the token cannot read', async () => {
    unlocked.put('elsewhere', { title: 'Autre espace', blocks: [] }, 60_000);

    expect((await read('elsewhere')).isError).toBe(true);
  });
});

describe.skipIf(!url)('Sealed page routes for the app', () => {
  const schema = 'sealedhttp_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
  const purged: string[] = [];
  const unlocked = new UnlockedPages();
  const app = new Hono();
  app.onError((error, c) => c.json({}, error instanceof HTTPException ? error.status : 500));
  app.route('/', sealedPageRoutes(db, async (id) => { purged.push(id); }, unlocked));
  const call = (user: string, method: string, path: string, body?: unknown) =>
    app.request('/api/workspaces/ws/pages/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + user, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES ('w','ws','Workspace')");
    for (const [id, role] of [['author', 'member'], ['reader', 'viewer']] as const) {
      await db.query("INSERT INTO users(id,email) VALUES($1,$1||'@test')", [id]);
      await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashSecret(id), id]);
      await db.query("INSERT INTO memberships VALUES('w',$1,$2)", [id, role]);
    }
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('h','w','{}',$1,'workspace')", [plain]);
  });
  afterAll(async () => {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });

  it('lets only a writer seal a page, and purges its plain history', async () => {
    expect((await call('reader', 'PUT', 'h/sealed', { sealed: envelope })).status).toBe(403);
    expect((await call('author', 'PUT', 'h/sealed', { sealed: envelope })).status).toBe(204);
    expect(purged).toEqual(['h']);
  });

  it('keeps the password-wrapped key beside the page, for a recovery elsewhere', async () => {
    const recovery = { v: 1, kdf: { alg: 'PBKDF2-SHA256', salt: 'c2Fs', iterations: 600000 }, iv: 'aXY=', ct: 'Y3Q=' };
    expect((await call('author', 'PUT', 'h/sealed', { sealed: envelope, recovery })).status).toBe(204);

    expect(await (await call('reader', 'GET', 'h/sealed')).json()).toEqual({ sealed: envelope, recovery });
    expect((await call('author', 'PUT', 'h/sealed', { sealed: envelope, recovery: { v: 1 } })).status).toBe(400);
    await call('author', 'PUT', 'h/sealed', { sealed: envelope });
  });

  it('hands the envelope back to a reader', async () => {
    const res = await call('reader', 'GET', 'h/sealed');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sealed: envelope });
  });

  it('stores a file the app encrypted for a private page, and nothing for a page in the clear', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'blok-sealed-file-'));
    const previous = process.env.DATA_DIRECTORY;
    process.env.DATA_DIRECTORY = dir;
    try {
      const sealedBytes = new Uint8Array([1, 2, 3, 4, 5]);
      const upload = (user: string, page: string, body: BodyInit) => app.request('/api/workspaces/ws/pages/' + page + '/files', {
        method: 'POST', headers: { Authorization: 'Bearer ' + user, 'Content-Type': 'application/octet-stream' }, body,
      });

      const stored = await upload('author', 'h', sealedBytes);
      expect(stored.status).toBe(201);
      const { url: fileUrl } = await stored.json() as { url: string };
      expect(fileUrl).toMatch(/^\/files\/[0-9a-f]{32}\.bin$/);
      expect(new Uint8Array(await readFile(join(dir, 'uploads', fileUrl.slice('/files/'.length))))).toEqual(sealedBytes);
      expect((await db.query('SELECT 1 FROM assets WHERE name=$1', [fileUrl.slice('/files/'.length)])).rowCount).toBe(1);

      expect((await upload('reader', 'h', sealedBytes)).status).toBe(403);
      await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('clearfile','w','{}',$1,'workspace')", [plain]);
      expect((await upload('author', 'clearfile', sealedBytes)).status).toBe(409);
      expect((await upload('author', 'h', new Uint8Array(0))).status).toBe(400);
    } finally {
      if (previous === undefined) delete process.env.DATA_DIRECTORY; else process.env.DATA_DIRECTORY = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('records an unlock for the assistant, and forgets it on lock', async () => {
    expect((await call('author', 'PUT', 'h/unlocked', { title: 'Santé', blocks: [] })).status).toBe(204);
    expect(unlocked.get('h')).toEqual({ title: 'Santé', blocks: [] });

    expect((await call('author', 'DELETE', 'h/unlocked')).status).toBe(204);
    expect(unlocked.get('h')).toBeUndefined();
  });

  it('keeps the title and icon the sidebar saves for a private page, never its summary', async () => {
    const index = new Hono();
    registerIndexWrite(index, db, async () => {});
    const { rows } = await db.query<{ revision: string }>("SELECT revision::text FROM workspaces WHERE id='w'");
    const pages = (await db.query<{ id: string }>("SELECT id FROM pages WHERE workspace_id='w' AND NOT deleted ORDER BY id")).rows
      .map((p, position) => ({ id: p.id, title: p.id === 'h' ? 'Santé, vrai titre' : p.id, icon: '🩺', position }));
    const res = await index.request('/api/workspaces/ws/index', {
      method: 'PUT',
      headers: { Authorization: 'Bearer author', 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: Number(rows[0]!.revision), pages }),
    });

    expect(res.status).toBeLessThan(300);
    const { rows: [h] } = await db.query<{ metadata: Record<string, unknown> }>("SELECT metadata FROM pages WHERE id='h'");
    expect(h!.metadata).toMatchObject({ title: 'Santé, vrai titre', icon: '🩺', sealed: true });
    expect(h!.metadata).not.toHaveProperty('summary');
  });

  // The sidebar sends back whole metadata objects. A client that never heard of the summary
  // would erase an agent's; a forged one would put clear text on a sealed page.
  it('keeps the server-owned summary and excerpt whatever the sidebar sends back', async () => {
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('resume','w',$1,$2,'workspace')",
      [{ id: 'resume', title: 'resume', summary: 'Écrit par un agent' },
        { title: 'resume', blocks: [{ id: 'p', type: 'paragraph', data: { text: 'Le texte.' } }] }]);
    const index = new Hono();
    registerIndexWrite(index, db, async () => {});
    const { rows } = await db.query<{ revision: string }>("SELECT revision::text FROM workspaces WHERE id='w'");
    const pages = (await db.query<{ id: string }>("SELECT id FROM pages WHERE workspace_id='w' AND NOT deleted ORDER BY id")).rows
      .map((p, position) => ({ id: p.id, title: p.id, position,
        ...(p.id === 'h' ? { summary: 'Santé : le diagnostic', excerpt: 'Le diagnostic' } : {}) }));
    const res = await index.request('/api/workspaces/ws/index', {
      method: 'PUT',
      headers: { Authorization: 'Bearer author', 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: Number(rows[0]!.revision), pages }),
    });

    expect(res.status).toBeLessThan(300);
    const metadata = async (id: string) =>
      (await db.query<{ metadata: Record<string, unknown> }>('SELECT metadata FROM pages WHERE id=$1', [id])).rows[0]!.metadata;
    expect(await metadata('resume')).toMatchObject({ summary: 'Écrit par un agent', excerpt: 'Le texte.' });
    expect(await metadata('h')).not.toHaveProperty('summary');
    expect(await metadata('h')).not.toHaveProperty('excerpt');
  });

  it('refuses an unlock for a page that is not sealed', async () => {
    await db.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES ('plain','w','{}',$1,'workspace')", [plain]);

    expect((await call('author', 'PUT', 'plain/unlocked', { title: 'x', blocks: [] })).status).toBe(409);
  });
});
