import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageSearchText } from './page-search-text.ts';
import { saveProjection } from './projection.ts';
import { sealPageContent, UnlockedPages } from './sealed-pages.ts';
import { mcpBackend } from './hosted-mcp.ts';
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

  it('replaces the page with its envelope and a neutral title', async () => {
    expect(await sealPageContent(db, 'p', envelope)).toBe(true);
    const sealed = await row('p');

    expect(sealed.content).toEqual({ sealed: envelope });
    expect(sealed.metadata).toMatchObject({ title: 'Page privée', sealed: true });
    expect(sealed.metadata).not.toHaveProperty('icon');
    expect(JSON.stringify(sealed)).not.toMatch(/Santé|rendez-vous|Cardiologue|🩺/);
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
    expect(answer.text).toMatch(/verrouillée/);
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
