import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.SHELL_TEST_DATABASE_URL;

/**
 * Migration 34: the sidebar's title and emoji come from the document.
 *
 * They used to live twice — `content.title` (the editor's, through the Yjs
 * journal) and `metadata.title` (the index the sidebar and search read) — kept
 * in step by a hand-written copy in the client. Divergence showed as a wrong
 * title in the sidebar.
 */
describe.skipIf(!url)('migration 34 — page metadata derives from the document', () => {
  const schema = 'pagemeta_' + randomUUID().replaceAll('-', '');
  const owner = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema });
  const sql = readFile(
    process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url),
    'utf8',
  );
  const metadataOf = async (id: string): Promise<Record<string, unknown>> =>
    (await db.query('SELECT metadata FROM pages WHERE id=$1', [id])).rows[0].metadata as Record<string, unknown>;

  beforeAll(async () => {
    await owner.query('CREATE SCHEMA ' + schema);
    await db.query(await sql);
    await db.query("INSERT INTO users(id,email) VALUES('u1','t@t.test')");
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES('w1','demo','Demo')");
  });

  afterAll(async () => {
    await owner.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
    await owner.end();
  });

  it('recovers an index that had already drifted from its document', async () => {
    // Written before the trigger existed: the index says one thing, the document another.
    await db.query('ALTER TABLE pages DISABLE TRIGGER derive_metadata_insert');
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('drifted','w1','{"id":"drifted","title":"Ancien titre","icon":"📕"}',
             '{"title":"Vrai titre","icon":"📗","blocks":[]}','workspace')`);
    await db.query('ALTER TABLE pages ENABLE TRIGGER derive_metadata_insert');

    await db.query('DELETE FROM schema_migrations WHERE version=34');
    await db.query(await sql);

    const metadata = await metadataOf('drifted');

    expect(metadata.title).toBe('Vrai titre');
    expect(metadata.icon).toBe('📗');
  });

  it('takes the title and emoji from the document on insert', async () => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('fresh','w1','{"id":"fresh","title":"ignore"}','{"title":"Depuis le doc","icon":"🚀","blocks":[]}','workspace')`);

    const metadata = await metadataOf('fresh');

    expect(metadata.title).toBe('Depuis le doc');
    expect(metadata.icon).toBe('🚀');
  });

  it('follows the document when it is renamed', async () => {
    await db.query(`UPDATE pages SET content='{"title":"Renomme","icon":"🚀","blocks":[]}'::jsonb WHERE id='fresh'`);

    expect((await metadataOf('fresh')).title).toBe('Renomme');
  });

  it('drops the emoji from the sidebar when the document loses it', async () => {
    await db.query(`UPDATE pages SET content='{"title":"Renomme","blocks":[]}'::jsonb WHERE id='fresh'`);

    expect(await metadataOf('fresh')).not.toHaveProperty('icon');
  });

  it('leaves the index alone when the document says nothing about its title', async () => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('untitled','w1','{"id":"untitled","title":"Garde moi"}','{"blocks":[]}','workspace')`);

    // A document with no title has nothing to say; it must not blank the index.
    expect((await metadataOf('untitled')).title).toBe('Garde moi');
  });

  it('keeps the rest of the index untouched', async () => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('rich','w1','{"id":"rich","parentId":"fresh","cover":"c.png"}','{"title":"Riche","blocks":[]}','workspace')`);

    const metadata = await metadataOf('rich');

    expect(metadata).toMatchObject({ id: 'rich', parentId: 'fresh', cover: 'c.png', title: 'Riche' });
  });
});
