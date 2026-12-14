import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSecret } from '../auth/codes.ts';
import { WorkspaceError } from './workspace-scope.ts';
import { saveProjection } from './projection.ts';
import { workspaceDayRoutes } from './workspace-days.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
const mention = (day: string) =>
  `Réunion prévue <time datetime="${day}" data-blok-date-mention="">${day}</time> avec Aziz`;

describe.skipIf(!url)('Pages of a calendar day', () => {
  const schema = 'days_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: url });
  const db = new pg.Pool({ connectionString: url, options: '-csearch_path=' + schema + ',public -c jit=off' });
  const app = new Hono();
  app.onError((error, c) => c.json({}, error instanceof WorkspaceError ? error.status : 500));
  app.route('/', workspaceDayRoutes(db));
  const days = async (user: string, query: string) => {
    const res = await app.request('/api/workspaces/ws/days?' + query, { headers: { Authorization: 'Bearer ' + user } });
    expect(res.status).toBe(200);
    return (await res.json()).days as Record<string, { id: string; title: string; reasons: string[]; rowId?: string; blockId?: string; base?: string }[]>;
  };

  beforeAll(async () => {
    await admin.query('CREATE SCHEMA ' + schema);
    await db.query(await readFile(new URL('../../../service/schema.sql', import.meta.url), 'utf8'));
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES ('w','ws','Workspace')");
    for (const id of ['joce', 'other']) {
      await db.query("INSERT INTO users(id,email) VALUES($1,$1||'@test')", [id]);
      await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [hashSecret(id), id]);
      await db.query("INSERT INTO memberships VALUES('w',$1,'member')", [id]);
    }
    const page = (id: string, metadata: object, content: object, created: string, edited: string, visibility = 'workspace') =>
      db.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility,activity_created_at,activity_edited_at)
        VALUES($1,'w',$2,$3,$4,$5,$6)`, [id, metadata, content, visibility, created, edited]);
    await page('created', { title: 'Devis déménagement' }, { blocks: [] }, '2026-12-11T09:00:00Z', '2026-12-11T09:05:00Z');
    await page('edited', { title: 'Notes Linux' }, { blocks: [] }, '2026-12-01T10:00:00Z', '2026-12-11T15:00:00Z');
    await page('dated', { title: '@11 décembre 2026', titleDate: '2026-12-11' }, { blocks: [] }, '2026-12-05T10:00:00Z', '2026-12-05T10:00:00Z');
    await page('mentions', { title: 'Planning' }, { blocks: [{ id: 'b', type: 'paragraph', data: { text: mention('2026-12-11') } }] },
      '2026-11-20T10:00:00Z', '2026-11-20T10:00:00Z');
    await page('journal', { title: 'Moi' }, { blocks: [{ id: 'row1', type: 'database-row', data: { title: 'Jeudi 11 décembre 2026', properties: { d: '2026-12-11', t: 'x' } } }] },
      '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z');
    await page('secret', { title: 'Privé à other' }, { blocks: [] }, '2026-12-11T11:00:00Z', '2026-12-11T11:00:00Z', 'private');
    await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('secret','other','full','other')");
    // The stored forms of a date value (src/shared/database/date-value.ts):
    // a day, a day with a time, a range, and the legacy full timestamp.
    await page('forms', { title: 'Suivi' }, { blocks: [
      { id: 'db', type: 'database', content: ['timed'], data: { title: 'Séjours' } },
      { id: 'timed', type: 'database-row', parent: 'db', data: { title: 'Avec une heure', properties: { d: '2026-12-12T09:30' } } },
      { id: 'legacy', type: 'database-row', data: { title: 'Ancien horodatage', properties: { d: '2026-12-12T15:00:00.000Z' } } },
      { id: 'range', type: 'database-row', data: { title: 'Séjour', properties: { d: '2026-12-11/2026-12-13' } } },
      { id: 'model', type: 'database-row', data: { title: 'Modèle', template: true, properties: { d: '2026-12-12' } } },
      { id: 'untitled', type: 'database-row', data: { properties: { d: '2026-12-12' } } },
      // A row whose body is its own page (migration 33).
      { id: 'bodied', type: 'database-row', data: { title: 'Samedi 12 décembre 2026', pageId: 'body', properties: { d: '2026-12-12' } } },
    ] }, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z');
    await page('body', { id: 'body', parentId: 'forms' }, { blocks: [] }, '2026-12-12T08:00:00Z', '2026-12-12T20:00:00Z', 'inherit');
    await page('typed', { title: 'Écrite ce jour' }, { blocks: [] }, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z');
    await page('late', { title: 'Minuit à Paris' }, { blocks: [] }, '2026-12-10T23:30:00Z', '2026-12-10T23:30:00Z');
  });
  afterAll(async () => {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });

  it('gathers the pages created, edited, dated or mentioning the day, and the rows dated that day', async () => {
    const day = (await days('joce', 'from=2026-12-11&to=2026-12-11&tz=UTC'))['2026-12-11'] ?? [];
    const reasons = Object.fromEntries(day.map((entry) => [entry.rowId ?? entry.id, entry.reasons]));

    expect(reasons.created).toEqual(expect.arrayContaining(['created', 'edited']));
    expect(reasons.edited).toEqual(['edited']);
    expect(reasons.dated).toEqual(['dated']);
    expect(reasons.mentions).toEqual(['mentioned']);
    // A mention lives in a block, not only in a title: the day points at it.
    expect(day.find((entry) => entry.id === 'mentions')).toMatchObject({ blockId: 'b' });
    expect(reasons.row1).toEqual(['row']);
    expect(day.find((entry) => entry.rowId === 'row1')).toMatchObject({ id: 'journal', title: 'Jeudi 11 décembre 2026' });
  });

  it('reads every stored form of a date value, and skips templates', async () => {
    const all = await days('joce', 'from=2026-12-11&to=2026-12-13&tz=UTC');
    const rowsOf = (day: string) => (all[day] ?? []).filter((entry) => entry.reasons.includes('row')).map((entry) => entry.rowId);

    expect(rowsOf('2026-12-12')).toEqual(expect.arrayContaining(['timed', 'legacy', 'range', 'untitled', 'bodied']));
    expect(rowsOf('2026-12-12')).not.toContain('model');
    // A range is on each of its days.
    expect(rowsOf('2026-12-11')).toContain('range');
    expect(rowsOf('2026-12-13')).toContain('range');
    // The row says which base it comes from, when its base has a name.
    expect(all['2026-12-12']?.find((entry) => entry.rowId === 'timed')).toMatchObject({ base: 'Séjours' });
    expect(all['2026-12-12']?.find((entry) => entry.rowId === 'legacy')).not.toHaveProperty('base');
    // A row with no title of its own is named after its page, never blank.
    expect(all['2026-12-12']?.find((entry) => entry.rowId === 'untitled')).toMatchObject({ title: 'Suivi' });
  });

  it('shows the body of a row as that row, not as a nameless page', async () => {
    const day = (await days('joce', 'from=2026-12-12&to=2026-12-12&tz=UTC'))['2026-12-12'] ?? [];

    expect(day.map((entry) => entry.id)).not.toContain('body');
    expect(day.find((entry) => entry.rowId === 'bodied')).toMatchObject({ id: 'forms', title: 'Samedi 12 décembre 2026' });
    expect(day.find((entry) => entry.rowId === 'bodied')?.reasons).toEqual(expect.arrayContaining(['row', 'created', 'edited']));
  });

  it('counts a page as edited the day its content is written', async () => {
    const edited = async () => (await db.query<{ at: Date | null }>("SELECT activity_edited_at AS at FROM pages WHERE id='typed'")).rows[0]!.at;
    const before = await edited();
    const json = JSON.stringify({ blocks: [{ id: 'p', type: 'paragraph', data: { text: 'Bonjour' } }] });

    expect(await saveProjection(db, 'typed', json, { version: '0', lineage: null, sequence: null })).toBe('1');
    const after = await edited();
    expect(after?.getTime()).toBeGreaterThan(before?.getTime() ?? 0);
    expect(Date.now() - (after?.getTime() ?? 0)).toBeLessThan(60_000);

    // The same content again is no edit.
    expect(await saveProjection(db, 'typed', json, { version: '1', lineage: null, sequence: null })).toBe('1');
    expect((await edited())?.getTime()).toBe(after?.getTime());
  });

  it('never shows a page the reader cannot open', async () => {
    const day = (await days('joce', 'from=2026-12-11&to=2026-12-11&tz=UTC'))['2026-12-11'] ?? [];

    expect(day.map((entry) => entry.id)).not.toContain('secret');
    expect((await days('other', 'from=2026-12-11&to=2026-12-11&tz=UTC'))['2026-12-11']?.map((entry) => entry.id)).toContain('secret');
  });

  it('cuts the days in the reader time zone', async () => {
    const paris = await days('joce', 'from=2026-12-10&to=2026-12-11&tz=Europe/Paris');

    expect(paris['2026-12-11']?.map((entry) => entry.id)).toContain('late');
    expect(paris['2026-12-10']?.map((entry) => entry.id) ?? []).not.toContain('late');
  });

  it('refuses a range longer than a few months or an unknown time zone', async () => {
    const res = (query: string) => app.request('/api/workspaces/ws/days?' + query, { headers: { Authorization: 'Bearer joce' } });

    expect((await res('from=2026-01-01&to=2026-12-31&tz=UTC')).status).toBe(400);
    expect((await res('from=2026-12-01&to=2026-12-31&tz=Mars/Olympus')).status).toBe(400);
  });
});
