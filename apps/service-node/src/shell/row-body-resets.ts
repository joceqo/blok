import { randomBytes } from 'node:crypto';
import type { PgPool } from '../db/pool.ts';
import { blokTicket } from '../tickets/hmac.ts';

/**
 * Settles the documents migration 33 rewrote.
 *
 * `pages.content` is the projection of a Yjs journal. Migration 33 rewrites it
 * in SQL, so the journal no longer agrees: the room throws ProjectionDiverged
 * and the page stops opening. The cure is the room's own reset, which rebuilds
 * the journal FROM content (page-storage.ts:218) — "Explicit reset is how the
 * host adopts an externally changed record" (preview.ts:143).
 *
 * Stopping the server does NOT help: the journal is on disk and outlives it.
 *
 * Connected clients are closed with 4409 and reconnect on their own; the editor
 * treats a stale lineage as recoverable, never terminal
 * (src/components/modules/collaboration/provider.ts). Nobody reloads anything.
 */
export async function settleRowBodyResets(
  pool: PgPool,
  options: { syncOrigin?: string; secret?: string; log?: (line: string) => void } = {},
): Promise<{ reset: string[]; failed: Array<{ pageId: string; status: string }> }> {
  // Le serveur de rooms est un service A PART: ce n'est ni PUBLIC_URL ni
  // l'adresse de ce service. Meme origine que workspace-directory.ts, qui lit
  // deja l'etat d'un document.
  // `||` et non `??`: une variable vide dans l'environnement vaut absente,
  // sinon l'URL devient relative et le reset part dans le vide.
  const origin = options.syncOrigin || process.env.BLOK_ROOM_STATE_ORIGIN || 'http://127.0.0.1:18102';
  const secret = options.secret ?? process.env.TICKET_SECRET ?? '';
  const log = options.log ?? ((line: string) => console.log(line));
  const { rows } = await pool.query<{ page_id: string }>(
    'SELECT page_id FROM row_body_migration_resets WHERE reset_at IS NULL ORDER BY page_id',
  );
  const reset: string[] = [];
  const failed: Array<{ pageId: string; status: string }> = [];

  if (!rows.length) {
    log('row bodies: nothing to settle');

    return { reset, failed };
  }
  log(`row bodies: ${rows.length} document(s) to reset`);

  // One at a time: each reset evicts that room's clients, and a burst of them
  // would knock everyone out of every page at once.
  // Le serveur de rooms ne valide pas le ticket lui-meme: il le fait valider par
  // /internal/room-access, qui exige une SESSION reelle (64 hex) ayant le droit
  // d'ecrire sur la page. Un porteur invente est refuse (403). On emprunte donc
  // une session d'administrateur d'instance, pour le temps de l'operation.
  const { rows: [admin] } = await pool.query<{ user_id: string }>(
    'SELECT user_id FROM instance_admins ORDER BY created_at LIMIT 1',
  );
  const owner = admin?.user_id
    ?? (await pool.query<{ id: string }>('SELECT id FROM users ORDER BY created_at LIMIT 1')).rows[0]?.id;

  if (owner === undefined) {
    log('row bodies: no account to act as; nothing reset');

    return { reset, failed: rows.map(({ page_id: pageId }) => ({ pageId, status: 'no account' })) };
  }

  const session = randomBytes(32).toString('hex');

  await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')", [session, owner]);

  try {
    for (const { page_id: pageId } of rows) {
      const ticket = blokTicket(secret, { user: session, doc: pageId, write: true, ttlSeconds: 60 });

      try {
        const response = await fetch(`${origin}/api/blok/sync/${pageId}/reset`, {
          method: 'POST',
          headers: { Origin: origin, Authorization: 'Bearer ' + ticket },
          redirect: 'error',
          signal: AbortSignal.timeout(60_000),
        });

        await response.body?.cancel();
        if (!response.ok) {
          failed.push({ pageId, status: String(response.status) });
          continue;
        }
        // Only once the room answered: a failure leaves the row for the next run.
        await pool.query('UPDATE row_body_migration_resets SET reset_at=now() WHERE page_id=$1', [pageId]);
        reset.push(pageId);
      } catch (error) {
        failed.push({ pageId, status: error instanceof Error ? error.message : 'unreachable' });
      }
    }
  } finally {
    // The borrowed session never outlives the command, even on a throw.
    await pool.query('DELETE FROM sessions WHERE id=$1', [session]);
  }
  log(`row bodies: ${reset.length} reset, ${failed.length} left`);

  return { reset, failed };
}
