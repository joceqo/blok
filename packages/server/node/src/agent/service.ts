import type { AgentSessions } from './session.ts';

/**
 * The agent, over HTTP, for whoever holds the page: the desktop shell today,
 * a server tomorrow. The CLI it drives is wherever the subscription is
 * signed in, which is why this lives in a service and not in the shell.
 */
export interface AgentRoutes {
  handle(request: Request): Promise<Response>;
}

export interface AgentRouteOptions {
  sessions: AgentSessions;
}

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function createAgentRoutes(options: AgentRouteOptions): AgentRoutes {
  const { sessions } = options;

  return {
    async handle(request) {
      const url = new URL(request.url);

      if (url.pathname === '/account' && request.method === 'GET') {
        try {
          return Response.json(await sessions.account());
        } catch (error) {
          return Response.json({ error: reason(error) }, { status: 502 });
        }
      }

      if (url.pathname === '/limits' && request.method === 'GET') {
        try {
          return Response.json(await sessions.limits());
        } catch (error) {
          return Response.json({ error: reason(error) }, { status: 502 });
        }
      }

      if (url.pathname === '/ask' && request.method === 'POST') {
        const body = await request.json().catch(() => null) as
          { conversationId?: unknown; text?: unknown; resumeThreadId?: unknown; cwd?: unknown } | null;
        const conversationId = typeof body?.conversationId === 'string' ? body.conversationId : '';
        const text = typeof body?.text === 'string' ? body.text : '';
        // No conversation id, no thread to pin: answering anyway would hand the
        // user an answer that forgets itself.
        if (!conversationId || !text) {
          return Response.json({ error: 'conversationId et text sont requis' }, { status: 400 });
        }

        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const encoder = new TextEncoder();
            const push = (event: string, data: unknown) => controller.enqueue(encoder.encode(sse(event, data)));
            try {
              const answer = await sessions.ask(conversationId, text, {
                ...(typeof body?.resumeThreadId === 'string' ? { resumeThreadId: body.resumeThreadId } : {}),
                ...(typeof body?.cwd === 'string' ? { cwd: body.cwd } : {}),
                onDelta: (piece) => push('delta', { delta: piece }),
              });
              // The thread id travels with the answer: it is what the caller
              // stores beside the conversation to pick it up again later.
              push('done', answer);
            } catch (error) {
              push('error', { error: reason(error) });
            } finally {
              controller.close();
            }
          },
        });

        return new Response(stream, {
          headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
        });
      }

      return Response.json({ error: 'Route inconnue' }, { status: 404 });
    },
  };
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
