import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSecret } from '../auth/codes.ts';
import { WorkspaceError } from './workspace-scope.ts';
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
    return (await res.json()).days as Record<string, { id: string; title: string; reasons: string[]; rowId?: string; blockId?: string }[]>;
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
