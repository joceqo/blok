import { createServer, type Server } from 'node:http';
import { URL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { OutboundError, OutboundFailure, OutboundFetcher, type OutboundPolicy } from './fetcher.ts';

/** Any http URL: these tests are about time, and their origin is on loopback. */
const LOOPBACK: OutboundPolicy = { validate: (raw, base) => new URL(raw, base) };

let server: Server | undefined;
const timers: NodeJS.Timeout[] = [];

afterEach(async () => {
  for (const timer of timers.splice(0)) clearInterval(timer);
  await new Promise<void>((done) => {
    if (!server) return done();
    server.closeAllConnections();
    server.close(() => done());
  });
  server = undefined;
});

function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  server = createServer(handler);
  return new Promise((resolve) => server?.listen(0, '127.0.0.1', () => {
    const address = server?.address();
    resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`);
  }));
}

/** A body that never ends: one byte every 50 ms, so the socket is never idle. */
function trickle(response: import('node:http').ServerResponse): void {
  timers.push(setInterval(() => response.write('x'), 50));
}

describe('OutboundFetcher deadline', () => {
  it('gives up on a body that trickles past the deadline, though the socket is never idle', async () => {
    const origin = await listen((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      trickle(response);
    });
    const started = Date.now();
    const failure = await new OutboundFetcher(LOOPBACK)
      .get(`${origin}/`, { timeoutMs: 400, maxBytes: 1 << 20, maxRedirects: 0 })
      .then(() => 'none', (error: unknown) => (error instanceof OutboundError ? error.failure : error));

    expect(failure).toBe(OutboundFailure.TimedOut);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('closes a redirect it follows instead of reading its body', async () => {
    let redirectClosed = false;
    const origin = await listen((request, response) => {
      if (request.url === '/final') {
        response.end('<title>done</title>');
        return;
      }
      request.socket.on('close', () => { redirectClosed = true; });
      response.writeHead(302, { Location: '/final' });
      trickle(response);
    });

    const fetched = await new OutboundFetcher(LOOPBACK)
      .get(`${origin}/start`, { timeoutMs: 2_000, maxBytes: 1 << 20, maxRedirects: 2 });
    fetched.release();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(redirectClosed).toBe(true);
    expect(Buffer.from(fetched.body).toString()).toBe('<title>done</title>');
  });
});
