import { describe, expect, it } from 'vitest';

import { MAX_MEMBER_DOCUMENT_SOCKETS, MAX_MEMBER_SOCKETS, MemberSockets } from './member-sockets.ts';

describe('MemberSockets', () => {
  it('gives one member at most eight sockets on one document', () => {
    const sockets = new MemberSockets();
    for (let i = 0; i < MAX_MEMBER_DOCUMENT_SOCKETS; i++) {
      expect(sockets.claim('ana', 'doc')).toBeDefined();
    }

    expect(sockets.claim('ana', 'doc')).toBeUndefined();
    expect(sockets.claim('ben', 'doc')).toBeDefined();
  });

  /**
   * The host admits 256 sockets in all. Eight per document only, and one
   * member with passes for 32 documents held every one of them: everyone
   * else's sync answered 503.
   */
  it('caps one member across documents, far below what the host admits', () => {
    const sockets = new MemberSockets();
    let held = 0;
    for (let doc = 0; doc < 64; doc++) {
      for (let i = 0; i < MAX_MEMBER_DOCUMENT_SOCKETS; i++) {
        if (sockets.claim('mallory', `doc-${doc}`) !== undefined) held += 1;
      }
    }

    expect(held).toBe(MAX_MEMBER_SOCKETS);
    expect(MAX_MEMBER_SOCKETS).toBeLessThanOrEqual(32);
    expect(sockets.claim('ben', 'doc-0')).toBeDefined();
  });

  it('frees a slot on release, and counts a socket that is closing as gone', () => {
    const sockets = new MemberSockets();
    const slots = Array.from({ length: MAX_MEMBER_DOCUMENT_SOCKETS }, () => sockets.claim('ana', 'doc'));
    expect(sockets.claim('ana', 'doc')).toBeUndefined();

    const [first, second] = slots;
    if (first) sockets.release(first);
    expect(sockets.claim('ana', 'doc')).toBeDefined();

    if (second) second.ws = { readyState: 2 };
    expect(sockets.claim('ana', 'doc')).toBeDefined();
  });
});
