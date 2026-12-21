import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createShellApp } from './app.ts';

const databaseUrl = process.env.SHELL_TEST_DATABASE_URL;
const schemaPath = process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url);

// Un partage de page prévient son destinataire dans la boîte de réception.
describe.skipIf(!databaseUrl)('notification de partage de page', () => {
  const schema = 'test_share_notice_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const db = new pg.Pool({ connectionString: databaseUrl, options: '-csearch_path=' + schema });
  const app = createShellApp(db, 'b'.repeat(32), new Set(), async () => {});

  function share(user: string, page: string, target: string, level?: string) {
    return app.request('/api/workspaces/demo/pages/' + page + '/shares/' + target, {
      method: level ? 'PUT' : 'DELETE', headers: { Authorization: 'Bearer ' + user },
      body: level ? JSON.stringify({ level }) : undefined,
    });
  }
  async function shared(user: string) {
    const res = await app.request('/api/workspaces/demo/notifications', { headers: { Authorization: 'Bearer ' + user } });
    expect(res.status).toBe(200);
    const inbox = await res.json() as { notifications: { type: string }[] };
    return inbox.notifications.filter(n => n.type === 'page_shared');
  }

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    const sql = await readFile(schemaPath, 'utf8');
    await db.query(sql);
    // Le schéma se rejoue à chaque démarrage : la migration doit le supporter.
    await db.query(sql);
    await db.query(`INSERT INTO users(id,email,name) VALUES ('owner','owner@test','Camille'),('reader','reader@test','');
      INSERT INTO workspaces(id,slug,name) VALUES ('w','demo','Demo');
      INSERT INTO memberships VALUES ('w','owner','member'),('w','reader','member');
      INSERT INTO pages(id,workspace_id,metadata,visibility,deleted) VALUES
        ('res','w','{"title":"Espace ressources V2"}','private',false),
        ('child','w','{"parentId":"res","title":"Sous-page"}','inherit',false);
      INSERT INTO pages(id,workspace_id,metadata,content,visibility,deleted) VALUES
        ('vault','w','{"title":"Page privée","sealed":true}','{"sealed":{"v":1,"alg":"AES-256-GCM","iv":"x","ct":"y"}}','private',false)`);
    for (const u of ['owner', 'reader']) {
      await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [createHash('sha256').update(u).digest('hex'), u]);
    }
  });
  afterAll(async () => {
    await db.end();
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await admin.end(); }
  });
  beforeEach(async () => {
    await db.query(`TRUNCATE page_shares; DELETE FROM workspace_notifications;
      INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES ('res','owner','full','owner'),('vault','owner','full','owner')`);
  });

  it('prévient le destinataire d’un nouveau partage, avec l’auteur, le titre et le niveau', async () => {
    expect((await share('owner', 'res', 'reader', 'view')).status).toBe(200);
    expect(await shared('reader')).toMatchObject([
      { type: 'page_shared', pageId: 'res', pageTitle: 'Espace ressources V2', shareLevel: 'view', actorName: 'Camille', readAt: null },
    ]);
    expect(await shared('owner')).toEqual([]);
  });

  it('prévient d’une hausse de droit, mais pas d’un niveau identique ni d’une baisse', async () => {
    expect((await share('owner', 'res', 'reader', 'edit')).status).toBe(200);
    expect((await share('owner', 'res', 'reader', 'edit')).status).toBe(200);
    expect((await share('owner', 'res', 'reader', 'view')).status).toBe(200);
    expect((await shared('reader')).map(n => (n as { shareLevel?: string }).shareLevel)).toEqual(['edit']);
    expect((await share('owner', 'res', 'reader', 'full')).status).toBe(200);
    expect((await shared('reader')).map(n => (n as { shareLevel?: string }).shareLevel)).toEqual(['full', 'edit']);
  });

  it('ne prévient pas celui qui se partage une page à lui-même', async () => {
    expect((await share('owner', 'child', 'owner', 'full')).status).toBe(200);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM workspace_notifications WHERE type='page_shared'");
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('nomme l’auteur par son adresse quand il n’a pas de nom', async () => {
    expect((await share('owner', 'res', 'reader', 'full')).status).toBe(200);
    expect((await share('reader', 'res', 'owner', 'view')).status).toBe(200);
    expect((await share('reader', 'res', 'owner', 'full')).status).toBe(200);
    expect(await shared('owner')).toMatchObject([{ actorName: 'reader@test', shareLevel: 'full' }]);
  });

  it('ne livre jamais le titre d’une page scellée', async () => {
    expect((await share('owner', 'vault', 'reader', 'view')).status).toBe(200);
    const [notice] = await shared('reader');
    expect(notice).toMatchObject({ type: 'page_shared', pageId: 'vault', shareLevel: 'view' });
    expect(notice).not.toHaveProperty('pageTitle');
  });

  it('retire la notification de la boîte quand le partage est révoqué', async () => {
    expect((await share('owner', 'res', 'reader', 'view')).status).toBe(200);
    expect((await share('owner', 'res', 'reader')).status).toBe(200);
    expect(await shared('reader')).toEqual([]);
  });

  it('ne propose à la mention que les personnes qui peuvent lire la page, partages hérités compris', async () => {
    const mentionable = async (user: string, page: string) => {
      const res = await app.request('/api/workspaces/demo/pages/' + page + '/mentionable', { headers: { Authorization: 'Bearer ' + user } });
      return { status: res.status, body: res.status === 200 ? await res.json() as { people: unknown[] } : undefined };
    };
    expect(await mentionable('owner', 'child')).toEqual({ status: 200, body: { people: [{ id: 'owner', name: 'Camille', email: 'owner@test' }] } });
    expect((await share('owner', 'res', 'reader', 'view')).status).toBe(200);
    expect((await mentionable('owner', 'child')).body?.people).toEqual([
      { id: 'owner', name: 'Camille', email: 'owner@test' },
      { id: 'reader', name: 'reader@test', email: 'reader@test' },
    ]);
    // Une page qu'on ne lit pas ne livre pas ses lecteurs.
    expect((await share('owner', 'res', 'reader')).status).toBe(200);
    expect((await mentionable('reader', 'child')).status).toBe(404);
  });

});
