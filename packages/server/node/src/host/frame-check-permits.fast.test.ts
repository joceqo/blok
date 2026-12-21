import { createServer, type Server } from 'node:http';
import { URL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { OutboundFetcher } from '../outbound/fetcher.ts';
import { defaultTestHostOptions, invokeHost } from '../test-kit/invoke-host.ts';

let origin: Server | undefined;

afterEach(async () => {
  await new Promise<void>((done) => {
    if (!origin) return done();
    origin.closeAllConnections();
    origin.close(() => done());
  });
  origin = undefined;
});

/**
 * A frame check holds an outbound permit for the page, then asks for another
 * for its oEmbed. A caller may hold two: two checks at once each held one and
 * waited on the other's, and both answered "unknown" at the 10 s deadline.
 */
describe('@fast frame-check outbound permits', () => {
  it('answers two concurrent checks from one caller with their oEmbed, well before the deadline', async () => {
    origin = createServer((request, response) => {
      if (request.url?.startsWith('/oembed')) {
        setTimeout(() => {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end('{"type":"video","version":"1.0","title":"Clip"}');
        }, 200);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<html><head><link rel="alternate" type="application/json+oembed" href="/oembed?u=1"></head></html>');
    });
    const base = await new Promise<string>((resolve) => origin?.listen(0, '127.0.0.1', () => {
      const address = origin?.address();
      resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`);
    }));
    const options = {
      ...defaultTestHostOptions(),
      rateLimitPerMinute: 600,
      fetcher: new OutboundFetcher({ validate: (raw, at) => new URL(raw, at) }),
    };
    const check = () => invokeHost(options, {
      method: 'GET',
      path: `/frame-check?url=${encodeURIComponent(`${base}/page`)}`,
    });

    const started = Date.now();
    const answers = await Promise.all([check(), check()]);

    expect(Date.now() - started).toBeLessThan(3_000);
    for (const answer of answers) {
      expect(JSON.parse(answer.body).oembed?.title ?? JSON.parse(answer.body).title).toBe('Clip');
    }
  }, 15_000);
});
