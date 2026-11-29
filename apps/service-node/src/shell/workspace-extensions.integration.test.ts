import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShellApp } from './app.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
describe.skipIf(!url)('workspace extensions', () => {
  const schema = 'ext_' + randomUUID().replaceAll('-', '');
  const owner = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema });
  const app = createShellApp(db, 's'.repeat(32), new Set());
  const sql = readFile(process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url), 'utf8');

  function call(user: string | null, path: string, method = 'GET', body?: object, workspace = 'alpha') {
    return app.request('/api/workspaces/' + workspace + '/extensions' + path, {
      method,
      headers: user ? { Authorization: 'Bearer ' + user } : {},
      body: body && JSON.stringify(body),
    });
  }
  const install = (id: string, module = 'export default () => ({});', revision = 'r1') =>
    ({ revision, module, manifest: { name: 'Démo', tools: ['demo'] } });
  async function installed(user: string, workspace = 'alpha') {
    const response = await call(user, '', 'GET', undefined, workspace);
    expect(response.status).toBe(200);
    return (await response.json() as { extensions: { id: string }[] }).extensions;
  }

  beforeAll(async () => {
    await owner.query('CREATE SCHEMA ' + schema);
    await db.query(await sql);
    await db.query(`INSERT INTO users(id,email,name) SELECT id,id||'@example.test',id FROM unnest(ARRAY['ada','bob','zoe']) id;
      INSERT INTO workspaces(id,slug,name) VALUES('a','alpha','Alpha'),('b','beta','Beta');
      INSERT INTO memberships VALUES('a','ada','admin'),('a','bob','member'),('b','zoe','admin');`);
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

  it('serves an installed extension as a module every member can import', async () => {
    const id = randomUUID();
    expect((await call('ada', '/' + id, 'PUT', install(id))).status).toBe(200);

    const module = await call('bob', '/' + id + '/module.js');
    expect(module.status).toBe(200);
    // A module, not JSON: the client imports it, so no eval is needed anywhere.
    expect(module.headers.get('content-type')).toContain('javascript');
    expect(await module.text()).toBe('export default () => ({});');
    expect(await installed('bob')).toMatchObject([{ id, name: 'Démo' }]);
  });

  it('keeps serving the revision that was installed, not what the page says now', async () => {
    const id = randomUUID();
    await call('ada', '/' + id, 'PUT', install(id, 'export default () => ({v: 1});', 'r1'));
    // The page an extension lives in stays editable. If editing it changed
    // what runs, anyone who can edit the page could change everyone's editor
    // without an install ever happening.
    expect(await (await call('bob', '/' + id + '/module.js')).text()).toContain('v: 1');

    await call('ada', '/' + id, 'PUT', install(id, 'export default () => ({v: 2});', 'r2'));
    expect(await (await call('bob', '/' + id + '/module.js')).text()).toContain('v: 2');
    expect((await installed('bob')).find(e => e.id === id)).toMatchObject({ revision: 'r2' });
  });

  it('lets only an admin install or remove one', async () => {
    const id = randomUUID();
    expect((await call('bob', '/' + id, 'PUT', install(id))).status).toBe(403);
    await call('ada', '/' + id, 'PUT', install(id));
    expect((await call('bob', '/' + id, 'DELETE')).status).toBe(403);
    expect((await call('ada', '/' + id, 'DELETE')).status).toBe(200);
    expect((await call('bob', '/' + id + '/module.js')).status).toBe(404);
  });

  it('keeps an extension inside the space it was installed in', async () => {
    const id = randomUUID();
    await call('ada', '/' + id, 'PUT', install(id));
    expect((await call('zoe', '/' + id + '/module.js', 'GET', undefined, 'beta')).status).toBe(404);
    expect(await installed('zoe', 'beta')).toEqual([]);
  });

  it('says so when an id already belongs to another space, instead of claiming success', async () => {
    const id = randomUUID();

    await call('ada', '/' + id, 'PUT', install(id, 'export default () => ({mine: true});'));
    // zoe administers beta. The row guard already refuses to overwrite alpha's
    // extension — but answering 200 would tell her she installed something
    // that is not there, and she would go looking for a bug in her code.
    const collided = await call('zoe', '/' + id, 'PUT', install(id, 'export default () => ({hers: true});'), 'beta');

    expect(collided.status).toBe(409);
    expect(await (await call('bob', '/' + id + '/module.js')).text()).toContain('mine');
    expect(await installed('zoe', 'beta')).toEqual([]);
  });

  it('refuses a stranger, an unknown space and a malformed install', async () => {
    const id = randomUUID();
    expect((await call(null, '')).status).toBe(401);
    expect((await call('zoe', '')).status).toBe(403);
    expect((await call('ada', '', 'GET', undefined, 'nowhere')).status).toBe(404);
    expect((await call('ada', '/not-a-uuid', 'PUT', install('x'))).status).toBe(400);
    expect((await call('ada', '/' + id, 'PUT', { revision: 'r1' })).status).toBe(400);
    expect((await call('ada', '/' + id, 'PUT', { module: 'x', revision: 'r1' })).status).toBe(400);
  });
});
