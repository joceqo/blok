import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PgPool } from '../db/pool.ts';
import { settleRowBodyResets } from './row-body-resets.ts';

const SECRET = 'a'.repeat(48);

interface Call { sql: string; params: unknown[] }

/** A pool that answers the queue query and records every write. */
const poolWith = (pending: string[]): { pool: PgPool; calls: Call[] } => {
  const calls: Call[] = [];
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('SELECT page_id')) return { rows: pending.map((page_id) => ({ page_id })) };
      // The reset borrows an instance admin's session to speak to the room.
      if (sql.includes('instance_admins')) return { rows: [{ user_id: 'admin-1' }] };
      if (sql.includes('FROM users')) return { rows: [{ id: 'admin-1' }] };

      return { rows: [] };
    }),
  } as unknown as PgPool;

  return { pool, calls };
};

const settled = (calls: Call[]): unknown[] =>
  calls.filter((c) => c.sql.includes('UPDATE row_body_migration_resets')).map((c) => c.params[0]);

describe('settling the documents migration 33 rewrote', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resets each pending document and marks it settled', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

    vi.stubGlobal('fetch', fetchMock);
    const { pool, calls } = poolWith(['page-a', 'page-b']);

    const report = await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    expect(report.reset).toEqual(['page-a', 'page-b']);
    expect(report.failed).toEqual([]);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'http://sync.test/api/blok/sync/page-a/reset',
      'http://sync.test/api/blok/sync/page-b/reset',
    ]);
    expect(settled(calls)).toEqual(['page-a', 'page-b']);
  });

  it('carries a signed write ticket for the document it resets', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

    vi.stubGlobal('fetch', fetchMock);
    const { pool } = poolWith(['page-a']);

    await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const auth = String((init?.headers as Record<string, string>).Authorization);
    const claims = JSON.parse(Buffer.from(auth.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;

    // The room refuses a ticket naming another document, and refuses a read-only one.
    expect(claims.doc).toBe('page-a');
    expect(claims.write).toBe(true);
    // /internal/room-access demands a real session id, not an invented actor.
    expect(String(claims.user)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('leaves a document unsettled when the room refuses, and keeps going', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      new Response(null, { status: url.includes('page-a') ? 503 : 204 }));

    vi.stubGlobal('fetch', fetchMock);
    const { pool, calls } = poolWith(['page-a', 'page-b']);

    const report = await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    // page-a stays in the queue for the next run; a refusal must not strand page-b.
    expect(report.failed).toEqual([{ pageId: 'page-a', status: '503' }]);
    expect(report.reset).toEqual(['page-b']);
    expect(settled(calls)).toEqual(['page-b']);
  });

  it('keeps the document queued when the room is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    const { pool, calls } = poolWith(['page-a']);

    const report = await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    expect(report.reset).toEqual([]);
    expect(report.failed).toEqual([{ pageId: 'page-a', status: 'ECONNREFUSED' }]);
    expect(settled(calls)).toEqual([]);
  });

  it('does nothing, and asks the room nothing, when the queue is empty', async () => {
    const fetchMock = vi.fn();

    vi.stubGlobal('fetch', fetchMock);
    const { pool, calls } = poolWith([]);

    const report = await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    expect(report.reset).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled(calls)).toEqual([]);
  });

  it('talks to the ROOM server, not to this service', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('BLOK_ROOM_STATE_ORIGIN', '');
    vi.stubEnv('PUBLIC_URL', 'https://blok.example');
    const { pool } = poolWith(['page-a']);

    // No syncOrigin: the default must be the room server's own address, never
    // PUBLIC_URL — a reset sent to this service 503s and the page stays broken.
    await settleRowBodyResets(pool, { secret: SECRET, log: () => undefined });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:18102/api/blok/sync/page-a/reset');
  });

  it('borrows a session only for the operation, and always gives it back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('boom'); }));
    const { pool, calls } = poolWith(['page-a']);

    await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    // Even when every reset fails, the borrowed session must not survive.
    expect(calls.some((c) => c.sql.includes('INSERT INTO sessions'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('DELETE FROM sessions'))).toBe(true);
  });
});
