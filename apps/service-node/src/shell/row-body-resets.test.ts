import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PgPool } from '../db/pool.ts';
import { enableRowBodyPages, settleRowBodyResets } from './row-body-resets.ts';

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
    // A stubbed global outlives restoreAllMocks, and the room-contract test
    // below needs the real fetch.
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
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
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const auth = String(headers.Authorization);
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

  it('presents no Origin the room would refuse', async () => {
    // What bin/blok-journal-room.mjs builds: the public origin plus
    // ALLOWED_ORIGINS. The room's own loopback address is never in it.
    const allowed = new Set(['https://blok.example', 'tauri://localhost']);
    const seen: Array<string | undefined> = [];
    const room = createServer((request, response) => {
      seen.push(request.headers.origin);
      // collab/room/preview.ts:241 — an origin that is PRESENT and unknown is
      // refused outright, before the ticket is even read. Absent is fine.
      if (request.headers.origin !== undefined && !allowed.has(request.headers.origin)) {
        response.writeHead(403).end();

        return;
      }
      response.writeHead(request.headers.authorization === undefined ? 401 : 204).end();
    });

    await new Promise<void>((listening) => { room.listen(0, '127.0.0.1', listening); });
    const { port } = room.address() as AddressInfo;

    try {
      const { pool } = poolWith(['page-a']);

      const report = await settleRowBodyResets(pool, {
        syncOrigin: `http://127.0.0.1:${port}`, secret: SECRET, log: () => undefined,
      });

      expect(report.failed).toEqual([]);
      expect(report.reset).toEqual(['page-a']);
      expect(seen).toEqual([undefined]);
    } finally {
      await new Promise((closed) => room.close(closed));
    }
  });

  it('reports why the room refused, not just the status code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('origin not allowed\n', { status: 403 })));
    const { pool } = poolWith(['page-a']);

    const report = await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    // Twenty-five bare "403" say nothing about which of the room's refusals
    // was hit; its own words name it.
    expect(report.failed[0]?.status).toContain('origin not allowed');
    expect(report.failed[0]?.status).toContain('403');
  });

  it('reports the cause behind an opaque network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw Object.assign(new Error('fetch failed'), { cause: new Error('ECONNREFUSED 127.0.0.1:18102') });
    }));
    const { pool } = poolWith(['page-a']);

    const report = await settleRowBodyResets(pool, { syncOrigin: 'http://sync.test', secret: SECRET, log: () => undefined });

    // Node reports every transport error as "fetch failed"; the cause is what
    // tells you the room is down rather than refusing you.
    expect(report.failed[0]?.status).toContain('ECONNREFUSED');
  });

  it('turns the migration on, and names the two steps that must follow', async () => {
    const { pool, calls } = poolWith([]);
    const said: string[] = [];

    await enableRowBodyPages(pool, { log: (line) => said.push(line) });

    // Without a command, an operator has to UPDATE instance_settings by hand —
    // and the setting alone does nothing: migration 33 runs at startup, and the
    // pages it rewrites stay unopenable until settle recalls their journals.
    expect(calls.some((c) => c.sql.includes('row_body_pages=true'))).toBe(true);
    expect(said.join('\n')).toContain('restart');
    expect(said.join('\n')).toContain('rowbodies settle');
  });
});
