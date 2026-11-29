import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { PgPool } from '../db/pool.ts';
import { inTransaction } from './bootstrap.ts';
import { sessionDigest } from './session.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';

/**
 * Where the assistant's conversations survive the machine they were held on.
 *
 * A conversation belongs to the member who held it, inside the space it was
 * held in — not to the space. A workmate reading the same pages must not read
 * what someone else asked, so every statement here carries both `workspace_id`
 * and `user_id`, and a row is never found by its id alone.
 *
 * The desktop app reaches this through its embedded server, a hosted install
 * through the same routes over the network: one store, not two.
 */
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
/** A transport guard, not a retention policy: the store keeps every chat. */
const chatLimit = 1 << 20;
const PAGE = 20, MAX_PAGE = 100;

/**
 * Where a page of the history stops, as a keyset over `(updated_at, id)`.
 *
 * Opaque on purpose: a caller that reads an offset out of it starts depending
 * on positions that shift under it. It is handed back only when a further page
 * exists — one field carries both facts, so the response cannot claim there is
 * more and withhold the means to ask for it. bb shipped that pair as
 * `hasOlderRows: true` with a null cursor, and those threads rendered blank
 * for ever; here it is unrepresentable rather than guarded against.
 */
const cursorOf = (row: { updatedAt: Date; id: string }) =>
  Buffer.from(row.updatedAt.toISOString() + '|' + row.id).toString('base64url');

function readCursor(raw: string | undefined) {
  if (raw === undefined) return null;
  const [at, id, ...rest] = Buffer.from(raw, 'base64url').toString().split('|');
  // A cursor this service did not write is refused, not interpreted: paging on
  // from a guess would silently skip or repeat conversations.
  if (rest.length || !id || !uuid.test(id) || Number.isNaN(Date.parse(at ?? '')))
    throw new WorkspaceError(400, 'Invalid history cursor');
  return { at, id };
}

function readLimit(raw: string | undefined) {
  if (raw === undefined) return PAGE;
  const size = Number(raw);
  if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE)
    throw new WorkspaceError(400, 'Page size must be between 1 and ' + MAX_PAGE);
  return size;
}

export function createWorkspaceChats(pool: PgPool) {
  const router = new Hono();
  router.all(
    '/:id?',
    bodyLimit({ maxSize: chatLimit, onError: (c) => c.json({ error: 'Conversation too large' }, 413) }),
    async (c) => {
      const digest = sessionDigest(c);
      if (!digest) throw new WorkspaceError(401, 'Sign in required');
      const id = c.req.param('id');
      const method = c.req.method;
      const write = method === 'PUT' || method === 'DELETE';
      if (!(write ? !!id : method === 'GET' && !id))
        return c.json({ error: 'Method not allowed' }, 405);
      // Rejected before the transaction: a malformed id is the caller's
      // mistake, not a question to put to the database.
      if (id && !uuid.test(id)) throw new WorkspaceError(400, 'Invalid conversation');
      const turns = method === 'PUT' ? (await c.req.json().catch(() => null))?.turns : undefined;
      if (method === 'PUT' && !Array.isArray(turns)) throw new WorkspaceError(400, 'Invalid conversation');
      // Read before the transaction opens: a malformed page request is the
      // caller's mistake, not a question worth a database round trip.
      const after = write ? null : readCursor(c.req.query('cursor'));
      const limit = write ? 0 : readLimit(c.req.query('limit'));

      return await inTransaction(pool, async (db) => {
        if (!write) await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        // A viewer asks the assistant too, so membership is the whole gate.
        const { workspace_id, user_id } = await readWorkspaceScope(db, digest, c.req.param('slug')!, write);
        if (method === 'DELETE') {
          const gone = await db.query('DELETE FROM workspace_chats WHERE id=$1 AND workspace_id=$2 AND user_id=$3',
            [id, workspace_id, user_id]);
          if (!gone.rowCount) throw new WorkspaceError(404, 'Conversation not found');
          return c.json({ ok: true });
        }
        if (method === 'PUT') {
          // The id is the caller's, so a collision with a workmate's chat must
          // not overwrite it: the clause refuses rather than the conflict.
          const saved = await db.query(
            `INSERT INTO workspace_chats(id,workspace_id,user_id,turns) VALUES($1,$2,$3,$4)
             ON CONFLICT(id) DO UPDATE SET turns=EXCLUDED.turns,updated_at=now()
             WHERE workspace_chats.workspace_id=$2 AND workspace_chats.user_id=$3`,
            [id, workspace_id, user_id, JSON.stringify(turns)]);
          if (!saved.rowCount) throw new WorkspaceError(409, 'Conversation held by someone else');
          return c.json({ ok: true });
        }
        // One row beyond the page: whether a further page exists is a fact about
        // the store, and asking it this way needs no second count query.
        const { rows } = await db.query<{ id: string; turns: unknown; updatedAt: Date }>(
          `SELECT id,turns,updated_at AS "updatedAt" FROM workspace_chats
           WHERE workspace_id=$1 AND user_id=$2
             AND ($3::timestamptz IS NULL OR (updated_at,id) < ($3,$4))
           ORDER BY updated_at DESC,id DESC LIMIT $5`,
          [workspace_id, user_id, after?.at ?? null, after?.id ?? null, limit + 1]);
        const chats = rows.slice(0, limit);
        return c.json(rows.length > limit
          ? { chats, nextCursor: cursorOf(chats[chats.length - 1]!) }
          : { chats });
      });
    },
  );
  return router;
}
