import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { URL } from 'node:url';

import { sharedOutboundPermits } from './permits.ts';
import { rawGet } from './raw-fetch.ts';
import { readBounded } from './read-body.ts';

export const USER_AGENT = 'blok-server (+https://blokeditor.com)';

export enum OutboundFailure {
  Blocked = 'Blocked',
  TooLarge = 'TooLarge',
  TimedOut = 'TimedOut',
  TooManyRedirects = 'TooManyRedirects',
  RateLimited = 'RateLimited',
  UnsupportedContentEncoding = 'UnsupportedContentEncoding',
}

export class OutboundError extends Error {
  constructor(readonly failure: OutboundFailure) {
    super('Outbound destination is not permitted.');
  }
}

export interface ByteRange {
  start: number;
  end: number;
}

export interface FetchLimits {
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  hop?: () => boolean;
  truncate?: boolean;
  upload?: boolean;
  caller?: string;
  range?: ByteRange;
}

export interface FetchResponse {
  statusCode: number;
  body: Uint8Array;
  contentType: string;
  finalUrl: string;
  headers: Record<string, string[]>;
  redirects: number;
  release(): void;
}

export interface OutboundPolicy {
  /** The conformance build's policy: fetch over the raw loopback client. */
  readonly exactOrigin?: boolean;
  validate(raw: string, base?: URL): URL;
  /** Judges every address a host name resolves to. Absent: no DNS guard. */
  addressAllowed?(address: string): boolean;
}

export class ExactOriginPolicy implements OutboundPolicy {
  readonly exactOrigin = true;

  constructor(
    readonly origin: string,
    readonly port: number,
  ) {}

  validate(raw: string, base?: URL): URL {
    let url: URL;
    let original = raw;
    try {
      url = base === undefined ? new URL(raw) : new URL(raw, base);
      if (base !== undefined) {
        original = new URL(raw, base).href;
      }
    } catch {
      throw new OutboundError(OutboundFailure.Blocked);
    }
    if (
      url.protocol !== 'http:'
      || url.hostname !== '127.0.0.1'
      || url.port !== String(this.port)
      || url.username !== ''
      || url.password !== ''
      || !original.startsWith(this.origin)
      || (original.length > this.origin.length && !'/?#'.includes(original[this.origin.length] ?? ''))
    ) {
      throw new OutboundError(OutboundFailure.Blocked);
    }
    return url;
  }
}

/** Go's `forbidden` list (C#'s ForbiddenNetworks), in the same order. */
const FORBIDDEN_NETWORKS = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '0.0.0.0/8',
  '169.254.0.0/16', '192.0.0.0/24', '192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24',
  '192.88.99.0/24', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4', '255.255.255.255/32',
  '100.64.0.0/10', '168.63.129.16/32', '::/96', '::ffff:0:0:0/96', '100::/64', '2001::/23', '2001:2::/48', '2001:db8::/32',
  '2001::/32', 'fc00::/7', 'fec0::/10', 'fe80::/10', 'ff00::/8', '2002::/16',
  '64:ff9b::/96', '64:ff9b:1::/48', '5f00::/16', '2001:10::/28', '2001:20::/28',
  '3fff::/20', '100:0:0:1::/64',
];

const forbidden = new BlockList();
for (const network of FORBIDDEN_NETWORKS) {
  const [prefix = '', bits = ''] = network.split('/');
  forbidden.addSubnet(prefix, Number(bits), isIP(prefix) === 6 ? 'ipv6' : 'ipv4');
}

/** An IPv4-mapped IPv6 address is judged as the IPv4 address it carries, as Go's `Unmap` does. */
function unmapped(address: string): { address: string; family: 'ipv4' | 'ipv6' } {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  if (isIP(bare) === 4) return { address: bare, family: 'ipv4' };
  const mapped = /^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:(.+)$/.exec(bare)?.[1];
  if (mapped !== undefined) {
    if (isIP(mapped) === 4) return { address: mapped, family: 'ipv4' };
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hex) {
      const high = Number.parseInt(hex[1] ?? '0', 16);
      const low = Number.parseInt(hex[2] ?? '0', 16);
      return { address: `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, family: 'ipv4' };
    }
  }
  return { address: bare, family: 'ipv6' };
}

/**
 * Go's DefaultPolicy (C#'s GuardedOutboundPolicy): http or https on 80 or 443,
 * a host, no userinfo, and never an address in a forbidden range — checked on
 * an IP literal here, and on every address a name resolves to at connect time.
 */
export class GuardedOutboundPolicy implements OutboundPolicy {
  readonly exactOrigin = false;

  validate(raw: string, base?: URL): URL {
    let url: URL;
    try {
      url = base === undefined ? new URL(raw) : new URL(raw, base);
    } catch {
      throw new OutboundError(OutboundFailure.Blocked);
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (
      raw.trim() === ''
      || /[\u0000-\u001f\u007f]/.test(raw)
      || (url.protocol !== 'http:' && url.protocol !== 'https:')
      || host === ''
      || url.username !== ''
      || url.password !== ''
      || (url.port !== '' && url.port !== '80' && url.port !== '443')
      || (isIP(host) !== 0 && !this.addressAllowed(host))
    ) {
      throw new OutboundError(OutboundFailure.Blocked);
    }
    return url;
  }

  addressAllowed(address: string): boolean {
    const judged = unmapped(address);
    if (isIP(judged.address) === 0) return false;
    return !forbidden.check(judged.address, judged.family);
  }
}

/** A DNS lookup that refuses the whole host when any address it resolves to is forbidden. */
function guardedLookup(allowed: (address: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { all: true, family: options.family }, (error, addresses) => {
      if (error) {
        callback(error, '', 0);
        return;
      }
      if (addresses.length === 0 || addresses.some((entry) => !allowed(entry.address))) {
        callback(new OutboundError(OutboundFailure.Blocked) as NodeJS.ErrnoException, '', 0);
        return;
      }
      if (options.all === true) {
        (callback as unknown as (err: null, all: LookupAddress[]) => void)(null, addresses);
        return;
      }
      const first = addresses[0];
      callback(null, first?.address ?? '', first?.family ?? 4);
    });
  };
}

export class DefaultBlockedPolicy implements OutboundPolicy {
  readonly exactOrigin = false;

  validate(): URL {
    throw new OutboundError(OutboundFailure.Blocked);
  }
}

async function readResponseBody(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
  truncate: boolean,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) {
      if (truncate) {
        const keep = maxBytes - (total - buf.length);
        if (keep > 0) {
          chunks.push(buf.subarray(0, keep));
        }
        break;
      }
      throw new OutboundError(OutboundFailure.TooLarge);
    }
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function headerText(value: string): string {
  const bytes = Buffer.from(value, 'latin1');
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return bytes.toString('utf8');
  } catch {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      out += String.fromCharCode(bytes[i]!);
    }
    return out;
  }
}

function headerLines(headers: http.IncomingHttpHeaders): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    out[name.toLowerCase()] = Array.isArray(value) ? value : [value];
  }
  return out;
}

function encoded(headers: Record<string, string[]>): boolean {
  for (const line of headers['content-encoding'] ?? []) {
    for (const token of line.split(',')) {
      const trimmed = token.trim();
      if (trimmed !== '' && trimmed.toLowerCase() !== 'identity') {
        return true;
      }
    }
  }
  return false;
}

export class OutboundFetcher {
  constructor(readonly policy: OutboundPolicy) {}

  async get(raw: string, limits: FetchLimits, signal?: AbortSignal): Promise<FetchResponse> {
    const deadline = Date.now() + limits.timeoutMs;
    const releasePermit = await sharedOutboundPermits.acquire(limits.upload === true, limits.caller ?? '', deadline);
    let released = false;
    let cancelRaw: (() => Promise<void>) | undefined;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      releasePermit();
    };
    try {
      if (this.policy.exactOrigin === true) {
        return await this.getConformance(raw, limits, release, deadline, (cancel) => {
          cancelRaw = cancel;
        });
      }
      return await this.getNetwork(raw, limits, release, deadline, signal);
    } catch (error) {
      await cancelRaw?.();
      release();
      throw error;
    }
  }

  private async getConformance(
    raw: string,
    limits: FetchLimits,
    release: () => void,
    deadline: number,
    onRawGet: (cancel: () => Promise<void>) => void,
  ): Promise<FetchResponse> {
    let redirects = 0;
    let current = raw;
    let base: URL | undefined;
    for (;;) {
      if (Date.now() > deadline) {
        throw new OutboundError(OutboundFailure.TimedOut);
      }
      const target = this.policy.validate(current, base);
      const path = `${target.pathname}${target.search}`;
      let response: Awaited<ReturnType<typeof rawGet>['promise']>;
      try {
        const fetch = rawGet(Number(target.port), path, limits.range, deadline);
        onRawGet(() => fetch.cancel());
        response = await fetch.promise;
      } catch (error) {
        if (error instanceof OutboundError) {
          throw error;
        }
        throw new OutboundError(OutboundFailure.Blocked);
      }
      const location = headerText(response.headers.location?.[0] ?? '');
      if (isRedirect(response.statusCode) && location !== '') {
        if (redirects >= limits.maxRedirects) {
          throw new OutboundError(OutboundFailure.TooManyRedirects);
        }
        if (limits.hop !== undefined && !limits.hop()) {
          throw new OutboundError(OutboundFailure.RateLimited);
        }
        base = target;
        try {
          current = new URL(location, target).href;
        } catch {
          throw new OutboundError(OutboundFailure.Blocked);
        }
        redirects += 1;
        continue;
      }
      const lengthHeader = response.headers['content-length']?.[0];
      const contentLength = lengthHeader === undefined ? undefined : Number.parseInt(lengthHeader, 10);
      let body: Buffer;
      try {
        body = await readBounded(
          response.body,
          Number.isFinite(contentLength) ? contentLength : undefined,
          response.headers,
          limits.maxBytes,
          limits.truncate === true,
        );
      } catch (error) {
        if (error instanceof OutboundError && error.failure === OutboundFailure.UnsupportedContentEncoding) {
          throw error;
        }
        throw error;
      }
      return {
        statusCode: response.statusCode,
        body: new Uint8Array(body),
        contentType: response.headers['content-type']?.[0]?.split(';')[0]?.trim() ?? '',
        finalUrl: target.href,
        headers: response.headers,
        redirects,
        release,
      };
    }
  }

  private async getNetwork(
    raw: string,
    limits: FetchLimits,
    release: () => void,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<FetchResponse> {
    let redirects = 0;
    let current = raw;
    let base: URL | undefined;
    const addressAllowed = this.policy.addressAllowed?.bind(this.policy);
    // One deadline for the whole fetch, body included, as Go's context has.
    // req.setTimeout is only an idle timer: a byte every few seconds resets it,
    // and one slow origin would hold an outbound permit indefinitely.
    let active: http.ClientRequest | undefined;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      active?.destroy(new OutboundError(OutboundFailure.TimedOut));
    }, Math.max(0, deadline - Date.now()));
    const follow = async (): Promise<FetchResponse> => {
      for (;;) {
        if (signal?.aborted) {
          throw signal.reason ?? new OutboundError(OutboundFailure.TimedOut);
        }
        if (Date.now() > deadline) {
          throw new OutboundError(OutboundFailure.TimedOut);
        }
        const target = this.policy.validate(current, base);
        const rangeHeader = limits.range === undefined
          ? undefined
          : limits.range.end < 0
            ? `bytes=${limits.range.start}-`
            : `bytes=${limits.range.start}-${limits.range.end}`;
        const headers: Record<string, string> = {
          Host: target.host,
          'User-Agent': USER_AGENT,
        };
        if (rangeHeader !== undefined) {
          headers.Range = rangeHeader;
        }
        const requester = target.protocol === 'https:' ? https : http;
        const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
          const req = requester.request(
            {
              protocol: target.protocol,
              hostname: target.hostname,
              port: target.port,
              path: `${target.pathname}${target.search}`,
              method: 'GET',
              headers,
              family: 4,
              agent: false,
              ...(addressAllowed === undefined ? {} : { lookup: guardedLookup(addressAllowed) }),
            },
            resolve,
          );
          active = req;
          req.on('error', reject);
          req.setTimeout(Math.max(0, deadline - Date.now()), () => {
            req.destroy();
            reject(new OutboundError(OutboundFailure.TimedOut));
          });
          req.end();
        });
        const headerMap = headerLines(response.headers);
        const location = headerText(response.headers.location ?? '');
        if (isRedirect(response.statusCode ?? 0) && location !== '') {
          // Closed, not drained: a redirect's body can be endless, and nothing reads it.
          response.destroy();
          if (redirects >= limits.maxRedirects) {
            throw new OutboundError(OutboundFailure.TooManyRedirects);
          }
          if (limits.hop !== undefined && !limits.hop()) {
            throw new OutboundError(OutboundFailure.RateLimited);
          }
          base = target;
          try {
            current = new URL(location, target).href;
          } catch {
            throw new OutboundError(OutboundFailure.Blocked);
          }
          redirects += 1;
          continue;
        }
        const body = await readResponseBody(response, limits.maxBytes, limits.truncate === true);
        return {
          statusCode: response.statusCode ?? 0,
          body,
          contentType: String(response.headers['content-type'] ?? '').split(';')[0]?.trim() ?? '',
          finalUrl: target.href,
          headers: headerMap,
          redirects,
          release,
        };
      }
    };
    try {
      return await follow();
    } catch (error) {
      if (timedOut) {
        throw new OutboundError(OutboundFailure.TimedOut);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function isOutboundFailure(error: unknown, failure: OutboundFailure): boolean {
  return error instanceof OutboundError && error.failure === failure;
}

export function upstreamExtent(response: FetchResponse): { start: number; total: number; ok: boolean } {
  const length = response.body.length;
  if (response.statusCode !== 206) {
    return { start: 0, total: length, ok: true };
  }
  const range = (response.headers['content-range']?.[0] ?? '').replace(/^bytes /, '');
  const [span, totalText] = range.split('/');
  const [startText, endText] = span?.split('-') ?? [];
  const start = Number.parseInt(startText ?? '', 10);
  const end = Number.parseInt(endText ?? '', 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start + 1 !== length) {
    return { start: 0, total: 0, ok: false };
  }
  if (totalText === '*') {
    return { start, total: -1, ok: true };
  }
  const total = Number.parseInt(totalText ?? '', 10);
  if (!Number.isFinite(total) || end >= total) {
    return { start: 0, total: 0, ok: false };
  }
  return { start, total, ok: true };
}

export { encoded };