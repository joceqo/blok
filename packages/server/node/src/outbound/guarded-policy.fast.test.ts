import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

import { GuardedOutboundPolicy, OutboundError, OutboundFailure, OutboundFetcher } from './fetcher.ts';

const LIMITS = { timeoutMs: 5_000, maxBytes: 1 << 16, maxRedirects: 3 };

function failureOf(run: () => unknown): OutboundFailure | 'none' {
  try {
    run();
  } catch (error) {
    if (error instanceof OutboundError) return error.failure;
    throw error;
  }
  return 'none';
}

async function asyncFailureOf(run: () => Promise<unknown>): Promise<OutboundFailure | 'none'> {
  try {
    await run();
  } catch (error) {
    if (error instanceof OutboundError) return error.failure;
    throw error;
  }
  return 'none';
}

describe('GuardedOutboundPolicy: the URL rules of the Go DefaultPolicy', () => {
  const policy = new GuardedOutboundPolicy();

  it.each([
    'https://superolly.app/fr.html',
    'http://example.com/',
    'https://example.com:443/a?b=c',
    'http://93.184.216.34/',
  ])('lets a public web page through: %s', (url) => {
    expect(failureOf(() => policy.validate(url))).toBe('none');
  });

  it.each([
    ['another scheme', 'ftp://example.com/'],
    ['a file', 'file:///etc/passwd'],
    ['userinfo', 'https://user:pass@example.com/'],
    ['a port other than 80 or 443', 'https://example.com:8443/'],
    ['loopback', 'http://127.0.0.1/'],
    ['IPv6 loopback', 'http://[::1]/'],
    ['cloud metadata', 'http://169.254.169.254/latest/meta-data'],
    ['a private network', 'http://192.168.1.10/'],
    ['an IPv4-mapped loopback', 'http://[::ffff:127.0.0.1]/'],
    ['the unspecified address', 'http://0.0.0.0/'],
    ['not a URL', 'nope'],
  ])('refuses %s', (_label, url) => {
    expect(failureOf(() => policy.validate(url))).toBe(OutboundFailure.Blocked);
  });

  it('resolves a relative redirect against its base before judging it', () => {
    const base = policy.validate('https://example.com/a/');
    expect(policy.validate('../b', base).href).toBe('https://example.com/b');
    expect(failureOf(() => policy.validate('http://127.0.0.1/', base))).toBe(OutboundFailure.Blocked);
  });

  it.each([
    ['188.114.97.2', true],
    ['2606:4700::6812:1', true],
    ['10.1.2.3', false],
    ['172.16.0.1', false],
    ['100.64.0.1', false],
    ['::1', false],
    ['fe80::1', false],
    ['fc00::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:7f00:1', false],
  ])('judges a resolved address: %s → allowed %s', (address, allowed) => {
    expect(policy.addressAllowed(address)).toBe(allowed);
  });
});

describe('OutboundFetcher with the guarded policy', () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    server = undefined;
  });

  it('never connects to a host whose name resolves to a forbidden address', async () => {
    let hits = 0;
    server = createServer((_request, response) => {
      hits += 1;
      response.end('<title>private</title>');
    });
    await new Promise<void>((done) => server?.listen(80, '127.0.0.1', () => done()).on('error', () => done()));

    const fetcher = new OutboundFetcher(new GuardedOutboundPolicy());
    expect(await asyncFailureOf(() => fetcher.get('http://localhost/', LIMITS))).toBe(OutboundFailure.Blocked);
    expect(hits).toBe(0);
  });
});
