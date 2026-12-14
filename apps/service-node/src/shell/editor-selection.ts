import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import type { PgPool } from '../db/pool.ts';
import { documentAccess } from './room-tickets.ts';
import { sessionDigest } from './session.ts';

interface Editor {
  actor: string;
  workspace: string;
  page: string;
  session: string;
}
interface Snapshot {
  workspace: string;
  page: string;
  selection: unknown;
}
type Mounted = { editor: Editor; ask(id: string): void };
type Pending = { mounted: Mounted; accept(value: unknown): void; fail(message: string): void };

/** Only window identity is retained between requests. The selected text is read on demand. */
export class EditorSelections {
  private windows = new Set<Mounted>();
  private pending = new Map<string, Pending>();

  mount(editor: Editor, ask: Mounted['ask']) {
    const mounted = { editor, ask };
    this.windows.add(mounted);
    return () => {
      this.windows.delete(mounted);
      for (const request of this.pending.values()) {
        if (request.mounted === mounted) request.fail('Editor closed before selection could be read.');
      }
    };
  }

  async read(actor: string, page?: string): Promise<Snapshot> {
    const matches = [...this.windows].filter(
      ({ editor }) => editor.actor === actor && (!page || editor.page === page),
    );
    const [mounted] = matches;
    if (!mounted) throw new Error('Open the page in the local Blok app first.');
    if (matches.length !== 1)
      throw new Error('Multiple editors are open. Specify a page or close the other window.');
    const id = randomUUID();
    if (this.pending.size >= 32) throw new Error('Selection reader is busy. Retry shortly.');
    const selection = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => finish(() => reject(new Error('Editor did not answer. Reopen the page and retry.'))),
        4000,
      );
      const finish = (callback: () => void) => {
        clearTimeout(timer);
        this.pending.delete(id);
        callback();
      };
      this.pending.set(id, {
        mounted,
        accept: (value) => finish(() => resolve(value)),
        fail: (message) => finish(() => reject(new Error(message))),
      });
      try {
        mounted.ask(id);
      } catch {
        finish(() => reject(new Error('Editor connection failed.')));
      }
    });
    return { workspace: mounted.editor.workspace, page: mounted.editor.page, selection };
  }

  answer(editor: Editor, id: string, selection: unknown, tooLarge = false): boolean {
    const request = this.pending.get(id);
    const target = request?.mounted.editor;
    if (
      !request ||
      !target ||
      target.actor !== editor.actor ||
      target.session !== editor.session ||
      target.workspace !== editor.workspace ||
      target.page !== editor.page
    )
      return false;
    if (tooLarge) request.fail('The selection is too large. Select a smaller range and retry.');
    else request.accept(selection);
    return true;
  }
}

export function editorSelectionRoutes(pool: PgPool, editors: EditorSelections) {
  const router = new Hono();
  router.use('*', bodyLimit({ maxSize: 96 << 10 }));
  router.all('/:page', async (c) => {
    const session = sessionDigest(c);
    if (!session) return c.json({ error: 'Sign in required' }, 401);
    const workspace = c.req.param('slug') ?? '';
    const page = c.req.param('page');
    const access = await documentAccess(pool, session, page, workspace);
    if (!access.read || !access.actor) return c.json({ error: 'Page unavailable' }, 404);
    const editor = { session, workspace, page, actor: access.actor };
    if (c.req.method === 'POST') {
      const data = await c.req.json().catch(() => null);
      if (data?.tooLarge === true && typeof data.id === 'string') {
        return editors.answer(editor, data.id, undefined, true)
          ? c.body(null, 204)
          : c.json({ error: 'Expired selection request' }, 410);
      }
      const selection = data?.selection;
      if (
        typeof data?.id !== 'string' ||
        !selection ||
        !Array.isArray(selection.blockIds) ||
        !selection.blockIds.every((id: unknown) => typeof id === 'string') ||
        typeof selection.text !== 'string' ||
        !Array.isArray(selection.stateVector) ||
        !selection.stateVector.every(
          (n: unknown) => Number.isInteger(n) && Number(n) >= 0 && Number(n) <= 255,
        )
      )
        return c.json({ error: 'Invalid selection' }, 400);
      return editors.answer(editor, data.id, selection)
        ? c.body(null, 204)
        : c.json({ error: 'Expired selection request' }, 410);
    }
    if (c.req.method !== 'GET') return c.body(null, 405);
    return streamSSE(c, async (stream) => {
      const unmount = editors.mount(editor, (id) => {
        void stream.writeSSE({ data: id }).catch(unmount);
      });
      stream.onAbort(unmount);
      try {
        await stream.write(': ready\n\n');
        while (!stream.aborted && !stream.closed) {
          await stream.sleep(15000);
          if (!stream.aborted) await stream.write(': alive\n\n');
        }
      } finally {
        unmount();
      }
    });
  });
  return router;
}
