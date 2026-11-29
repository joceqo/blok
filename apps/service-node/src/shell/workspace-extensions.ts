import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { PgPool } from '../db/pool.ts';
import { inTransaction } from './bootstrap.ts';
import { sessionDigest } from './session.ts';
import { readWorkspaceScope, WorkspaceError } from './workspace-scope.ts';

/**
 * Where an extension's code is served from.
 *
 * An extension is a page, but what is served is the SNAPSHOT an admin took
 * when they installed it, pinned to the revision they saw. The page stays
 * editable — so without the snapshot, anyone who can edit it could change
 * every member's editor with no install ever happening. Installing is the
 * act of trust, and it is deliberately not the same act as editing.
 *
 * The code goes out as a module, never as a string to evaluate: the client
 * `import()`s this URL, so no `eval` or `new Function` is needed anywhere and
 * a Content-Security-Policy stays possible later.
 */
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
/** A transport guard. An extension bigger than this is a bundle, not a page. */
const moduleLimit = 2 << 20;

export function createWorkspaceExtensions(pool: PgPool) {
  const router = new Hono();

  router.get('/:id/module.js', async (c) => {
    const digest = sessionDigest(c);

    if (!digest) throw new WorkspaceError(401, 'Sign in required');
    const id = c.req.param('id');

    if (!uuid.test(id)) throw new WorkspaceError(400, 'Invalid extension');

    const body = await inTransaction(pool, async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { workspace_id } = await readWorkspaceScope(db, digest, c.req.param('slug')!, false);
      const { rows } = await db.query<{ module: string }>(
        'SELECT module FROM workspace_extensions WHERE id=$1 AND workspace_id=$2', [id, workspace_id]);

      return rows[0]?.module;
    });

    // Not installed here is indistinguishable from not existing: a member of
    // one space learns nothing about another's extensions.
    if (body === undefined) throw new WorkspaceError(404, 'Extension not found');

    return c.body(body, 200, { 'Content-Type': 'text/javascript; charset=utf-8' });
  });

  router.all(
    '/:id?',
    bodyLimit({ maxSize: moduleLimit, onError: (c) => c.json({ error: 'Extension too large' }, 413) }),
    async (c) => {
      const digest = sessionDigest(c);

      if (!digest) throw new WorkspaceError(401, 'Sign in required');
      const id = c.req.param('id');
      const method = c.req.method;
      const write = method === 'PUT' || method === 'DELETE';

      if (!(write ? !!id : method === 'GET' && !id))
        return c.json({ error: 'Method not allowed' }, 405);
      if (id && !uuid.test(id)) throw new WorkspaceError(400, 'Invalid extension');

      const body = method === 'PUT' ? await c.req.json().catch(() => null) : undefined;

      if (method === 'PUT' && (typeof body?.module !== 'string' || !body.module
        || typeof body.revision !== 'string' || !body.revision
        || !body.manifest || typeof body.manifest !== 'object' || Array.isArray(body.manifest)))
        throw new WorkspaceError(400, 'An install needs a module, a revision and a manifest');

      return await inTransaction(pool, async (db) => {
        if (!write) await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const { workspace_id, user_id, role } = await readWorkspaceScope(db, digest, c.req.param('slug')!, write);

        // Installing changes what every member's editor runs, so it is an
        // admin act. Reading the list is not: a member has to know what is
        // running in their own editor.
        if (write && role !== 'admin')
          throw new WorkspaceError(403, 'Workspace administration required');

        if (method === 'DELETE') {
          const gone = await db.query('DELETE FROM workspace_extensions WHERE id=$1 AND workspace_id=$2',
            [id, workspace_id]);

          if (!gone.rowCount) throw new WorkspaceError(404, 'Extension not found');

          return c.json({ ok: true });
        }
        if (method === 'PUT') {
          // The id is the page's, and pages live in one space. The clause
          // refuses to overwrite another space's extension — and the rowCount
          // has to be read, or a refused install answers 200 and an admin goes
          // looking for a bug in code that was never served.
          const saved = await db.query(
            `INSERT INTO workspace_extensions(id,workspace_id,installed_by,revision,module,manifest)
             VALUES($1,$2,$3,$4,$5,$6)
             ON CONFLICT(id) DO UPDATE SET revision=EXCLUDED.revision,module=EXCLUDED.module,
               manifest=EXCLUDED.manifest,installed_by=EXCLUDED.installed_by,installed_at=now()
             WHERE workspace_extensions.workspace_id=$2`,
            [id, workspace_id, user_id, body.revision, body.module, JSON.stringify(body.manifest)]);

          if (!saved.rowCount) throw new WorkspaceError(409, 'That extension belongs to another workspace');

          return c.json({ ok: true });
        }
        const { rows } = await db.query(
          `SELECT id, revision, manifest->>'name' AS name, manifest,
                  installed_by AS "installedBy", installed_at AS "installedAt"
           FROM workspace_extensions WHERE workspace_id=$1 ORDER BY installed_at DESC,id`,
          [workspace_id]);

        return c.json({ extensions: rows });
      });
    },
  );

  return router;
}
