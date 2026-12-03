import { and, asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';

<<<<<<< Updated upstream
import { workspaceImages } from '../db/schema.ts';
import { requireWorkspaceRole } from '../http/workspace-access.ts';
import type { DbVariables } from '../middleware/db.ts';
import { requireUser } from '../middleware/require-user.ts';
import type { SessionVariables } from '../middleware/session.ts';
import { toWorkspaceImageJson } from '../workspace-images/serialize.ts';
=======
import { workspaceImages } from '@/db/schema.js';
import { requireWorkspaceRole } from '@/http/workspace-access.js';
import type { DbVariables } from '@/middleware/db.js';
import { requireUser } from '@/middleware/require-user.js';
import type { SessionVariables } from '@/middleware/session.js';
import { parseWorkspaceImagePatchBody } from '@/workspace-images/patch-body.js';
import { toWorkspaceImageJson } from '@/workspace-images/serialize.js';
>>>>>>> Stashed changes

type Env = { Variables: DbVariables & SessionVariables };

export const workspaceImageRoutes = new Hono<Env>();

workspaceImageRoutes.get('/api/workspaces/:workspaceId/images', requireUser(), async (context) => {
  const workspaceId = context.req.param('workspaceId');
  const db = context.get('db');

  await requireWorkspaceRole(db, context, workspaceId, 'read');

  const rows = await db
    .select()
    .from(workspaceImages)
    .where(eq(workspaceImages.workspaceId, workspaceId))
    .orderBy(asc(workspaceImages.createdAt));

  return context.json({
    images: rows.map((row) => toWorkspaceImageJson(row)),
  });
});

workspaceImageRoutes.post('/api/workspaces/:workspaceId/images', requireUser(), async (context) => {
  const workspaceId = context.req.param('workspaceId');
  const db = context.get('db');

  await requireWorkspaceRole(db, context, workspaceId, 'edit');

  const body: { storageKey?: string; byteSize?: string | number } = await context.req
    .json<{ storageKey?: string; byteSize?: string | number }>()
    .catch(() => ({}));

  const storageKey = typeof body.storageKey === 'string' ? body.storageKey.trim() : '';
  if (storageKey.length === 0) {
    return context.json({ error: 'invalid_storage_key' }, 400);
  }

  let byteSize = 0n;
  if (typeof body.byteSize === 'number' && Number.isInteger(body.byteSize) && body.byteSize >= 0) {
    byteSize = BigInt(body.byteSize);
  } else if (typeof body.byteSize === 'string' && /^\d+$/.test(body.byteSize)) {
    byteSize = BigInt(body.byteSize);
  } else {
    return context.json({ error: 'invalid_byte_size' }, 400);
  }

  const inserted = await db
    .insert(workspaceImages)
    .values({
      workspaceId,
      storageKey,
      byteSize,
    })
    .returning();

  const image = inserted[0];
  if (image === undefined) {
    return context.json({ error: 'insert_failed' }, 500);
  }

  return context.json({ image: toWorkspaceImageJson(image) }, 201);
});

workspaceImageRoutes.get(
  '/api/workspaces/:workspaceId/images/:imageId',
  requireUser(),
  async (context) => {
    const workspaceId = context.req.param('workspaceId');
    const imageId = context.req.param('imageId');
    const db = context.get('db');

    await requireWorkspaceRole(db, context, workspaceId, 'read');

    const row = (
      await db
        .select()
        .from(workspaceImages)
        .where(and(eq(workspaceImages.id, imageId), eq(workspaceImages.workspaceId, workspaceId)))
        .limit(1)
    )[0];
    if (row === undefined) {
      return context.json({ error: 'not_found' }, 404);
    }

    return context.json({ image: toWorkspaceImageJson(row) });
  },
);

workspaceImageRoutes.patch(
  '/api/workspaces/:workspaceId/images/:imageId',
  requireUser(),
  async (context) => {
    const workspaceId = context.req.param('workspaceId');
    const imageId = context.req.param('imageId');
    const db = context.get('db');

    await requireWorkspaceRole(db, context, workspaceId, 'edit');

    const existing = (
      await db
        .select({ id: workspaceImages.id })
        .from(workspaceImages)
        .where(and(eq(workspaceImages.id, imageId), eq(workspaceImages.workspaceId, workspaceId)))
        .limit(1)
    )[0];
    if (existing === undefined) {
      return context.json({ error: 'not_found' }, 404);
    }

    const raw: unknown = await context.req.json().catch(() => ({}));
    const parsed = parseWorkspaceImagePatchBody(raw);
    if (!parsed.ok) {
      return context.json({ error: parsed.reason }, 400);
    }

    const updated = await db
      .update(workspaceImages)
      .set(parsed.patch)
      .where(eq(workspaceImages.id, imageId))
      .returning();

    const image = updated[0];
    if (image === undefined) {
      return context.json({ error: 'not_found' }, 404);
    }

    return context.json({ image: toWorkspaceImageJson(image) });
  },
);

workspaceImageRoutes.delete(
  '/api/workspaces/:workspaceId/images/:imageId',
  requireUser(),
  async (context) => {
    const workspaceId = context.req.param('workspaceId');
    const imageId = context.req.param('imageId');
    const db = context.get('db');

    await requireWorkspaceRole(db, context, workspaceId, 'edit');

    const removed = await db
      .delete(workspaceImages)
      .where(and(eq(workspaceImages.id, imageId), eq(workspaceImages.workspaceId, workspaceId)))
      .returning({ id: workspaceImages.id });

    if (removed[0] === undefined) {
      return context.json({ error: 'not_found' }, 404);
    }

    return context.json({ ok: true });
  },
);