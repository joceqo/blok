import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapShell } from './bootstrap.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
describe.skipIf(!url)('bootstrap over an installation predating the numbered migrations', () => {
  const schema = 'bootstrap_' + randomUUID().replaceAll('-', '');
  const owner = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema });
  const sql = readFile(
    process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url),
    'utf8',
  );
  beforeAll(async () => {
    await owner.query('CREATE SCHEMA ' + schema);
    await db.query(await sql);
  });
  afterAll(async () => {
    await owner.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
    await owner.end();
  });

  // An installation served by the Go process gained workspaces.icon before that
  // column had a numbered migration: the column is there, its version is not.
  // Replaying the schema used to abort the whole bootstrap transaction on
  // "column icon of relation workspaces already exists", so the service never
  // reached its listener and the deployment stayed down.
  it('applies the schema when a column exists without its migration row', async () => {
    await db.query('DELETE FROM schema_migrations WHERE version=26');
    await expect(bootstrapShell(db, { BLOK_SCHEMA_PATH: process.env.SHELL_TEST_SCHEMA_PATH })).resolves.toBeUndefined();
    const { rows } = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema=$1 AND table_name='workspaces' AND column_name='icon'`,
      [schema],
    );
    expect(rows).toHaveLength(1);
  });
});
