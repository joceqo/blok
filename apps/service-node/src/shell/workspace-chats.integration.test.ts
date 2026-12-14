import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShellApp } from './app.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
describe.skipIf(!url)('workspace chats', () => {
  const schema = 'chats_' + randomUUID().replaceAll('-', '');
  const owner = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema });
  const app = createShellApp(db, 's'.repeat(32), new Set());
  const sql = readFile(process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url), 'utf8');

  function call(user: string | null, path: string, method = 'GET', body?: object, workspace = 'alpha') {
    return app.request('/api/workspaces/' + workspace + '/chats' + path, {
      method,
      headers: user ? { Authorization: 'Bearer ' + user } : {},
      body: body && JSON.stringify(body),
    });
  }
  const turns = (question: string) => [{ question, answer: 'Oui.', label: 'Recherche' }];
  async function held(user: string, workspace = 'alpha') {
    const response = await call(user, '', 'GET', undefined, workspace);
    expect(response.status).toBe(200);
    return (await response.json() as { chats: { id: string }[] }).chats;
  }

  beforeAll(async () => {
    await owner.query('CREATE SCHEMA ' + schema);
    await db.query(await sql);
    await db.query(`INSERT INTO users(id,email,name) SELECT id,id||'@example.test',id FROM unnest(ARRAY['ada','bob','zoe']) id;
      INSERT INTO workspaces(id,slug,name) VALUES('a','alpha','Alpha'),('b','beta','Beta');
      INSERT INTO memberships VALUES('a','ada','admin'),('a','bob','viewer'),('b','zoe','admin');`);
    for (const id of ['ada', 'bob', 'zoe']) {
      await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
        [createHash('sha256').update(id).digest('hex'), id]);
    }
  });
  afterAll(async () => {
    await db.end();
    try { await owner.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await owner.end(); }
  });

  it('hands a conversation back to the member who held it, and to no one else', async () => {
    const id = randomUUID();
    expect((await call('ada', '/' + id, 'PUT', { turns: turns('Qui parle ?') })).status).toBe(200);
    expect(await held('ada')).toMatchObject([{ id, turns: turns('Qui parle ?') }]);
    // The point of the row's user_id: a workmate in the same space reads nothing.
    expect(await held('bob')).toEqual([]);
    expect((await call('bob', '/' + id, 'GET')).status).toBe(405);
  });

  it('replaces what a conversation holds instead of stacking a second row', async () => {
    const id = randomUUID();
    await call('ada', '/' + id, 'PUT', { turns: turns('Premier') });
    await call('ada', '/' + id, 'PUT', { turns: [...turns('Premier'), ...turns('Second')] });
    const chat = (await held('ada')).find(c => c.id === id);
    expect(chat).toMatchObject({ turns: [{ question: 'Premier' }, { question: 'Second' }] });
  });

  it('lists the most recently held conversation first', async () => {
    const [older, newer] = [randomUUID(), randomUUID()];
    await call('zoe', '/' + older, 'PUT', { turns: turns('Hier') }, 'beta');
    await db.query("UPDATE workspace_chats SET updated_at=now()-interval '1 day' WHERE id=$1", [older]);
    await call('zoe', '/' + newer, 'PUT', { turns: turns("Aujourd'hui") }, 'beta');
    expect((await held('zoe', 'beta')).map(c => c.id)).toEqual([newer, older]);
  });

  it('forgets a conversation its holder deletes, and refuses to forget a workmate\'s', async () => {
    const id = randomUUID();
    await call('ada', '/' + id, 'PUT', { turns: turns('À oublier') });
    expect((await call('bob', '/' + id, 'DELETE')).status).toBe(404);
    expect((await held('ada')).some(c => c.id === id)).toBe(true);
    expect((await call('ada', '/' + id, 'DELETE')).status).toBe(200);
    expect((await held('ada')).some(c => c.id === id)).toBe(false);
  });

  it('keeps a conversation inside the space it was held in', async () => {
    const id = randomUUID();
    await call('ada', '/' + id, 'PUT', { turns: turns('Alpha seulement') });
    // ada is not in beta at all, so the space answers before the row does.
    expect((await call('ada', '/' + id, 'PUT', { turns: turns('Beta') }, 'beta')).status).toBe(403);
  });

  it('refuses a stranger, an unknown space and a malformed conversation', async () => {
    expect((await call(null, '', 'GET')).status).toBe(401);
    expect((await call('zoe', '', 'GET')).status).toBe(403);
    expect((await call('ada', '', 'GET', undefined, 'nowhere')).status).toBe(404);
    expect((await call('ada', '/not-a-uuid', 'PUT', { turns: turns('x') })).status).toBe(400);
    expect((await call('ada', '/' + randomUUID(), 'PUT', { turns: 'du texte' })).status).toBe(400);
    expect((await call('ada', '/' + randomUUID(), 'PUT', {})).status).toBe(400);
  });

  it('refuses to overwrite a workmate\'s conversation whose id was guessed', async () => {
    const id = randomUUID();
    await call('ada', '/' + id, 'PUT', { turns: turns('Le mien') });
    expect((await call('bob', '/' + id, 'PUT', { turns: turns('Écrasé') })).status).toBe(409);
    expect((await held('ada')).find(c => c.id === id)).toMatchObject({ turns: turns('Le mien') });
    expect(await held('bob')).toEqual([]);
  });

  it('walks the whole history in pages, each conversation appearing once', async () => {
    const ids: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      const id = randomUUID();
      ids.push(id);
      await call('zoe', '/' + id, 'PUT', { turns: turns('Page ' + n) }, 'beta');
      await db.query("UPDATE workspace_chats SET updated_at=now()-interval '1 hour'*$2 WHERE id=$1", [id, 5 - n]);
    }
    const walked: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const query = 'chats?limit=2' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const response = await app.request('/api/workspaces/beta/' + query, { headers: { Authorization: 'Bearer zoe' } });
      expect(response.status).toBe(200);
      const body = await response.json() as { chats: { id: string }[]; nextCursor?: string };
      expect(body.chats.length).toBeLessThanOrEqual(2);
      walked.push(...body.chats.map(c => c.id));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    // Concatenating the pages reproduces one unpaged read, in order and without
    // a repeat — the property the whole cursor exists to keep.
    expect(cursor).toBeUndefined();
    expect(walked).toEqual((await held('zoe', 'beta')).map(c => c.id));
    expect(new Set(walked).size).toBe(walked.length);
    expect(walked).toContain(ids[0]);
  });

  it('never says there is more without handing over the cursor to ask for it', async () => {
    const response = await app.request('/api/workspaces/beta/chats?limit=1', { headers: { Authorization: 'Bearer zoe' } });
    const body = await response.json() as { chats: unknown[]; nextCursor?: string };
    // bb shipped `hasOlderRows: true` with a null cursor and threads rendered
    // blank for ever. One field carries both facts, so it cannot be said.
    expect(Object.keys(body)).not.toContain('hasMore');
    expect(body.nextCursor).toEqual(expect.any(String));
  });

  it('refuses a cursor it did not write instead of guessing what it meant', async () => {
    const bad = async (cursor: string) =>
      (await app.request('/api/workspaces/beta/chats?cursor=' + encodeURIComponent(cursor),
        { headers: { Authorization: 'Bearer zoe' } })).status;
    expect(await bad('du-n-importe-quoi')).toBe(400);
    expect(await bad(Buffer.from('pas-une-date|' + randomUUID()).toString('base64url'))).toBe(400);
    expect(await bad(Buffer.from('2026-01-01T00:00:00Z|pas-un-uuid').toString('base64url'))).toBe(400);
  });

  it('clamps an absurd page size instead of handing over the whole history', async () => {
    const size = async (limit: string) => {
      const response = await app.request('/api/workspaces/beta/chats?limit=' + limit, { headers: { Authorization: 'Bearer zoe' } });
      return response.status === 200 ? (await response.json() as { chats: unknown[] }).chats.length : response.status;
    };
    expect(await size('0')).toBe(400);
    expect(await size('abc')).toBe(400);
    expect(await size('100000')).toBe(400);
  });

  it('lets a viewer keep their own conversations', async () => {
    const id = randomUUID();
    expect((await call('bob', '/' + id, 'PUT', { turns: turns('Je lis seulement') })).status).toBe(200);
    expect(await held('bob')).toMatchObject([{ id }]);
  });
});
