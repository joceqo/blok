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

  /**
   * The shape the editor actually writes.
   *
   * `readPageFields` only ever accepts an object — `{type:'emoji',value:'\u{1F4D7}'}` or
   * `{type:'image',url:'...'}` — and `exportPage` copies it into `content` as
   * is. The first trigger read it as a string, so the branch never fired and
   * the `ELSIF` below it stripped the key on every write: measured on a real
   * workspace, 4 pages carried an icon in their document and 0 in the index.
   *
   * The index stores a bare string because that is what draws it: the sidebar's
   * `isImageIcon` tells an emoji from a URL inside one string.
   */
  it('takes the emoji out of the object the editor writes', async () => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('objet','w1','{"id":"objet"}',
             '{"title":"Tenants","icon":{"type":"emoji","value":"\u{1F3E2}"},"blocks":[]}','workspace')`);

    expect((await metadataOf('objet')).icon).toBe('\u{1F3E2}');
  });

  it('keeps an image icon as the URL the sidebar loads', async () => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('image','w1','{"id":"image"}',
             '{"title":"Logo","icon":{"type":"image","url":"/files/logo.png"},"blocks":[]}','workspace')`);

    expect((await metadataOf('image')).icon).toBe('/files/logo.png');
  });

  it('drops the emoji when the object disappears from the document', async () => {
    await db.query(`UPDATE pages SET content='{"title":"Tenants","blocks":[]}'::jsonb WHERE id='objet'`);

    expect(await metadataOf('objet')).not.toHaveProperty('icon');
  });

  it('ignores an icon object it cannot draw rather than writing nonsense', async () => {
    // A peer on a newer format, or a corrupt write: the index would rather show
    // the default page glyph than a JSON blob in the sidebar.
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('inconnu','w1','{"id":"inconnu"}',
             '{"title":"Futur","icon":{"type":"lottie","src":"a.json"},"blocks":[]}','workspace')`);

    expect(await metadataOf('inconnu')).not.toHaveProperty('icon');
  });

  it('catches up the pages migration 34 left without their emoji', async () => {
    // What a real workspace looks like before migration 35: the document has
    // carried the icon all along, the index never received it.
    await db.query('ALTER TABLE pages DISABLE TRIGGER derive_metadata_insert');
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('retard','w1','{"id":"retard","title":"Tenants"}',
             '{"title":"Tenants","icon":{"type":"emoji","value":"\u{1F3E2}"},"blocks":[]}','workspace')`);
    await db.query('ALTER TABLE pages ENABLE TRIGGER derive_metadata_insert');

    await db.query('DELETE FROM schema_migrations WHERE version=35');
    await db.query(await sql);

    expect((await metadataOf('retard')).icon).toBe('\u{1F3E2}');
  });

  it('keeps the rest of the index untouched', async () => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
      VALUES('rich','w1','{"id":"rich","parentId":"fresh","cover":"c.png"}','{"title":"Riche","blocks":[]}','workspace')`);

    const metadata = await metadataOf('rich');

    expect(metadata).toMatchObject({ id: 'rich', parentId: 'fresh', cover: 'c.png', title: 'Riche' });
  });

  /**
   * Migration 38: a line that says what a page is, for an agent choosing among hundreds.
   *
   * `excerpt` is derived here, from the first paragraphs, on every write of the document.
   * `summary` is what an agent wrote on purpose (blok_update_page_summary): the document never
   * touches it. Two keys, so the automatic line cannot overwrite the written one by construction.
   */
  const page = async (id: string, blocks: unknown[], metadata: Record<string, unknown> = {}) => {
    await db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES($1,'w1',$2,$3,'workspace')`,
      [id, { id, ...metadata }, { title: id, blocks }]);
  };
  const paragraph = (text: unknown, type = 'paragraph') => ({ id: randomUUID(), type, data: { text } });

  it('takes the excerpt from the first paragraphs, past headings and empty lines', async () => {
    await page('extrait', [
      paragraph('Titre de section', 'header'),
      paragraph(''),
      paragraph([{ text: 'Les ' }, { text: 'factures', marks: { bold: true } }, { text: ' partent le 5.' }]),
      paragraph('<b>Relance</b>&nbsp;à  J+30.'),
    ]);

    expect((await metadataOf('extrait')).excerpt).toBe('Les factures partent le 5. Relance à J+30.');
  });

  it('cuts a long excerpt on a word, at most 160 characters with its ellipsis', async () => {
    const long = 'Une phrase assez longue pour dépasser la limite. '.repeat(6);
    await page('long', [paragraph(long)]);

    const excerpt = String((await metadataOf('long')).excerpt);

    expect(excerpt.length).toBeLessThanOrEqual(160);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(long.startsWith(excerpt.slice(0, -1))).toBe(true);
    expect(excerpt.at(-2)).not.toBe(' ');
  });

  it('follows the document, and drops the excerpt when no paragraph says anything', async () => {
    await page('suivi', [paragraph('Premier jet.')]);
    await db.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}',$2) WHERE id=$1`,
      ['suivi', JSON.stringify([paragraph('Version revue.')])]);
    expect((await metadataOf('suivi')).excerpt).toBe('Version revue.');

    await db.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}','[]') WHERE id='suivi'`);
    expect(await metadataOf('suivi')).not.toHaveProperty('excerpt');
  });

  it('never touches the summary an agent wrote', async () => {
    await page('resume', [paragraph('Texte.')], { summary: 'Écrit par un agent' });
    await db.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}',$2) WHERE id=$1`,
      ['resume', JSON.stringify([paragraph('Autre texte.')])]);

    expect(await metadataOf('resume')).toMatchObject({ summary: 'Écrit par un agent', excerpt: 'Autre texte.' });
  });

  it('forgets both lines when the page is sealed: they would leak a private page', async () => {
    await page('scelle', [paragraph('Mon diagnostic.')], { summary: 'Suivi médical' });
    await db.query(`UPDATE pages SET content='{"sealed":{"v":1,"alg":"AES-256-GCM","iv":"a","ct":"b"}}' WHERE id='scelle'`);

    const metadata = await metadataOf('scelle');

    expect(metadata).not.toHaveProperty('excerpt');
    expect(metadata).not.toHaveProperty('summary');
  });

  it('gives the pages written before migration 38 their excerpt', async () => {
    await db.query('ALTER TABLE pages DISABLE TRIGGER derive_metadata_insert');
    await page('avant', [paragraph('Déjà là.')]);
    await db.query('ALTER TABLE pages ENABLE TRIGGER derive_metadata_insert');
    expect(await metadataOf('avant')).not.toHaveProperty('excerpt');

    await db.query('DELETE FROM schema_migrations WHERE version=38');
    await db.query(await sql);

    expect((await metadataOf('avant')).excerpt).toBe('Déjà là.');
  });
});
