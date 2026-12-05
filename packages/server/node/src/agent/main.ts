import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { launchAgent } from './launch.ts';
import { createAgentSessions } from './session.ts';
import { createAgentRoutes } from './service.ts';
import { claudeStatusReader, readClaudeAccount, readClaudeUsage } from './claude.ts';

/**
 * The agent service: one long-lived CLI, its threads, and an HTTP door.
 *
 * It runs where the subscription is signed in — on the desktop that is the
 * user's own machine, which is why this is a local service and not a call the
 * shell makes itself.
 */
export async function startAgentService(options: {
  host?: string;
  port?: number;
  provider?: string;
  allowedOrigins?: readonly string[];
  baseInstructions?: string;
}): Promise<{ port: number; stop(): Promise<void> }> {
  const agent = await launchAgent({
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    onStderr: (line) => { if (/error|fatal/i.test(line)) console.warn(`[agent] ${line.slice(0, 300)}`); },
  });
  const sessions = createAgentSessions({
    rpc: agent.rpc,
    ...(options.baseInstructions === undefined ? {} : { baseInstructions: options.baseInstructions }),
  });
  const routes = createAgentRoutes({
    sessions,
    ...(options.allowedOrigins === undefined ? {} : { allowedOrigins: options.allowedOrigins }),
    readClaude: async () => {
      const account = await readClaudeAccount(claudeStatusReader());
      if (account === undefined) return undefined;
      const windows = await readClaudeUsage();
      return windows === undefined ? account : { ...account, windows };
    },
  });

  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      void (async () => {
        const url = `http://local${incoming.url ?? '/'}`;
        const request = new Request(url, {
          method: incoming.method ?? 'GET',
          headers: Object.entries(incoming.headers).flatMap(([key, value]) =>
            typeof value === 'string' ? [[key, value] as [string, string]] : []),
          ...(incoming.method === 'GET' || incoming.method === 'HEAD'
            ? {} : { body: Buffer.concat(chunks) }),
        });
        const response = await routes.handle(request);
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        if (!response.body) { outgoing.end(); return; }
        // Piped, not buffered: the answer has to reach the page as it is written.
        Readable.fromWeb(response.body as never).pipe(outgoing);
      })();
    });
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  console.log(`blok agent service listening on ${options.host ?? '127.0.0.1'}:${port}`);

  return {
    port,
    async stop() {
      agent.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
