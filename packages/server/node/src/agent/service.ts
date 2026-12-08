import type { AgentLimits, AgentSessions } from './session.ts';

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
  /**
   * Who may call. The shell runs in a Tauri webview, which announces itself as
   * `tauri://localhost` rather than the origin the supervisor publishes, so
   * both have to be named. A caller sending no origin is not a browser and is
   * already confined to the loopback the service listens on.
   */
  allowedOrigins?: readonly string[];
  /**
   * Whether the Host a request was sent to is this service's own. The service
   * has no secret, and a page that rebinds its name to the loopback sends no
   * Origin on a GET; its Host is still its own name. Absent: every host.
   */
  isOwnHost?(host: string): boolean;
  /** Claude Code's account, when its CLI is installed and signed in. */
  readClaude?(): Promise<AgentLimits | undefined>;
}

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function createAgentRoutes(options: AgentRouteOptions): AgentRoutes {
  const { sessions } = options;
  const allowed = options.allowedOrigins ?? [];

  /** The answer, with the header that lets the browser keep it. */
  const forOrigin = (origin: string | null, response: Response): Response => {
    if (origin === null) return response;
    response.headers.set('access-control-allow-origin', origin);
    response.headers.set('vary', 'origin');
    return response;
  };

  return {
    async handle(request) {
      const url = new URL(request.url);
      if (options.isOwnHost !== undefined && !options.isOwnHost(url.host)) {
        return Response.json({ error: 'Hôte refusé' }, { status: 403 });
      }
      const origin = request.headers.get('origin');
      // Only a browser sends one, and a browser from anywhere else has no
      // business spending this machine's subscription.
      if (origin !== null && allowed.length > 0 && !allowed.includes(origin)) {
        return Response.json({ error: 'Origine refusée' }, { status: 403 });
      }

      if (url.pathname === '/account' && request.method === 'GET') {
        try {
          return forOrigin(origin, Response.json(await sessions.account()));
        } catch (error) {
          return Response.json({ error: reason(error) }, { status: 502 });
        }
      }

      if (url.pathname === '/providers' && request.method === 'GET') {
        // Each provider answers for its own subscription; one being absent or
        // signed out must not take the others' figures down with it.
        const [codex, claude] = await Promise.all([
          sessions.limits().then((limits) => ({ provider: 'Codex', ...limits }), () => undefined),
          options.readClaude?.().then((account) => (account === undefined ? undefined : { provider: 'Claude Code', ...account }), () => undefined),
        ]);
        return forOrigin(origin, Response.json([codex, claude].filter((entry) => entry !== undefined)));
      }

      if (url.pathname === '/limits' && request.method === 'GET') {
        try {
          return forOrigin(origin, Response.json(await sessions.limits()));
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

        return forOrigin(origin, new Response(stream, {
          headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
        }));
      }

      return Response.json({ error: 'Route inconnue' }, { status: 404 });
    },
  };
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
