/**
 * Sockets one member may hold on one document. Eight covers a person with the
 * page open in several tabs and a reconnect in flight; past that, a client in
 * a reconnect loop is spending the room's memory, not using it.
 */
export const MAX_MEMBER_DOCUMENT_SOCKETS = 8;

/**
 * Sockets one member may hold across every document. The host admits 256 in
 * all: with only the per-document cap, one member with passes for 32 documents
 * could hold every one of them and leave the rest of the instance on 503.
 */
export const MAX_MEMBER_SOCKETS = 32;

/** A socket that is closing has already left: `ws` moves it out of OPEN on the peer's close frame. */
const OPEN = 1;

export interface MemberSocketSlot {
  readonly member: string;
  readonly doc: string;
  ws?: { readyState: number };
}

/**
 * The slots named members hold. A slot is taken before the handshake and still
 * empty while it runs, so a burst of upgrades cannot all pass the count before
 * any of them is counted.
 */
export class MemberSockets {
  private readonly byMember = new Map<string, Set<MemberSocketSlot>>();

  /** One slot for this member on this document, or nothing when a cap is reached. */
  claim(member: string, doc: string): MemberSocketSlot | undefined {
    let held = this.byMember.get(member);
    if (held === undefined) {
      held = new Set();
      this.byMember.set(member, held);
    }
    let live = 0;
    let liveOnDoc = 0;
    for (const slot of held) {
      if (slot.ws === undefined || slot.ws.readyState === OPEN) {
        live += 1;
        if (slot.doc === doc) liveOnDoc += 1;
      }
    }
    if (live >= MAX_MEMBER_SOCKETS || liveOnDoc >= MAX_MEMBER_DOCUMENT_SOCKETS) {
      if (held.size === 0) this.byMember.delete(member);
      return undefined;
    }
    const slot: MemberSocketSlot = { member, doc };
    held.add(slot);
    return slot;
  }

  release(slot: MemberSocketSlot): void {
    const held = this.byMember.get(slot.member);
    if (held === undefined) {
      return;
    }
    held.delete(slot);
    if (held.size === 0) {
      this.byMember.delete(slot.member);
    }
  }
}
