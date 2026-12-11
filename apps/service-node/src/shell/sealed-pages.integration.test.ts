import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageSearchText } from './page-search-text.ts';
import { saveProjection } from './projection.ts';
import { sealPageContent } from './sealed-pages.ts';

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
