import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.SHELL_TEST_DATABASE_URL;

/**
 * Migration 33: a database row's body becomes its own page.
 *
 * The body is the row's WHOLE subtree. A toggle's own children belong to it,
 * and leaving them behind would strand them in the parent document — the body
 * would come back in pieces.
 */
describe.skipIf(!url)('migration 33 — row bodies become pages', () => {
  const schema = 'rowbody_' + randomUUID().replaceAll('-', '');
  const owner = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema });
  const sql = readFile(
    process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url),
    'utf8',
  );

  const blocks = [
    { id: 'db', type: 'database', content: ['r1', 'r2'], data: { title: 'Projects' } },
    { id: 'r1', type: 'database-row', parent: 'db', content: ['b1', 'b2'], data: { properties: {}, position: 'a0' } },
    { id: 'b1', type: 'paragraph', parent: 'r1', data: { text: 'first line' } },
    { id: 'b2', type: 'toggle', parent: 'r1', content: ['b3'], data: { text: 'a toggle' } },
    { id: 'b3', type: 'paragraph', parent: 'b2', data: { text: 'inside the toggle' } },
    { id: 'r2', type: 'database-row', parent: 'db', data: { properties: {}, position: 'a1' } },
    { id: 'tail', type: 'paragraph', data: { text: 'after' } },
  ];

  beforeAll(async () => {
    await owner.query('CREATE SCHEMA ' + schema);
    await db.query(await sql);
    await db.query("INSERT INTO users(id,email) VALUES('u1','t@t.test')");
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES('w1','demo','Demo')");
    await db.query(
      "INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES('p1','w1','{\"id\":\"p1\"}',$1::jsonb,'workspace')",
      [JSON.stringify({ blocks })],
    );
    // Same body, but in the trash. The room refuses every write on a trashed
    // page, so this one must never be rewritten.
    await db.query(
      "INSERT INTO pages(id,workspace_id,metadata,content,visibility,trashed) VALUES('p2','w1','{\"id\":\"p2\"}',$1::jsonb,'workspace',true)",
      [JSON.stringify({ blocks })],
    );
  });

  afterAll(async () => {
    await owner.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
    await owner.end();
  });

  it('stays inert, and unmarked, while the host cannot mount a row page', async () => {
    await db.query(await sql);
    const { rows: [page] } = await db.query("SELECT jsonb_array_length(content->'blocks') AS n FROM pages WHERE id='p1'");
    const { rowCount } = await db.query('SELECT 1 FROM schema_migrations WHERE version=33');

    expect(Number(page.n)).toBe(7);
    // Unmarked on purpose: it must run the day the setting is turned on.
    expect(rowCount).toBe(0);
  });

  it('moves the whole subtree out and points the row at its page', async () => {
    await db.query('UPDATE instance_settings SET row_body_pages=true');
    await db.query(await sql);

    const { rows: [parent] } = await db.query("SELECT content->'blocks' AS blocks FROM pages WHERE id='p1'");
    const kept = parent.blocks as Array<Record<string, unknown>>;
    const { rows: [child] } = await db.query("SELECT id, content->'blocks' AS blocks FROM pages WHERE id<>'p1' AND workspace_id='w1'");
    const body = child.blocks as Array<Record<string, unknown>>;

    // The parent keeps the database, both rows and the trailing paragraph.
    expect(kept.map((b) => b.id)).toEqual(['db', 'r1', 'r2', 'tail']);
    // The nested paragraph is the one a direct-children-only read would drop.
    expect(body.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(JSON.stringify(body)).toContain('inside the toggle');

    const row = kept.find((b) => b.id === 'r1') as { data: Record<string, unknown>; content?: unknown };

    expect(row.data.pageId).toBe(child.id);
    // It no longer names children: they live in the page now.
    expect(row.content).toBeUndefined();
  });

  it('leaves no block whose parent is missing from its own page', async () => {
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM pages p, jsonb_array_elements(p.content->'blocks') b
      WHERE p.workspace_id='w1' AND coalesce(b->>'parent','')<>''
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.content->'blocks') s WHERE s->>'id'=b->>'parent')`);

    expect(rows[0].n).toBe(0);
  });

  it('queues the rewritten page for its room reset, and only that one', async () => {
    // `content` is a Yjs journal projection: without the reset the room throws
    // ProjectionDiverged and the page stops opening. A CREATED page has no
    // journal, so it needs none.
    const { rows } = await db.query('SELECT page_id FROM row_body_migration_resets ORDER BY page_id');

    expect(rows.map((r) => r.page_id)).toEqual(['p1']);
  });

  it('leaves a trashed page alone', async () => {
    const { rows: [page] } = await db.query("SELECT jsonb_array_length(content->'blocks') AS n FROM pages WHERE id='p2'");
    const { rowCount } = await db.query("SELECT 1 FROM row_body_migration_resets WHERE page_id='p2'");

    // Rewriting a trashed page strands it: the room answers 403 on every write,
    // so `blokctl rowbodies settle` can never recover it, and restoring it from
    // the trash would hand back a document that refuses to open.
    expect(Number(page.n)).toBe(7);
    expect(rowCount).toBe(0);
  });

  it('changes nothing when replayed', async () => {
    const before = await db.query("SELECT id, content FROM pages WHERE workspace_id='w1' ORDER BY id");

    await db.query(await sql);
    const after = await db.query("SELECT id, content FROM pages WHERE workspace_id='w1' ORDER BY id");

    expect(after.rows).toEqual(before.rows);
  });
});
