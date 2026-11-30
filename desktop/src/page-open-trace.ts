import type { Faro } from '@grafana/faro-web-sdk';

type TracePayload = Parameters<Faro['api']['pushTraces']>[0];
type Span = NonNullable<NonNullable<TracePayload['resourceSpans']>[number]['scopeSpans'][number]['spans']>[number];
type Result = 'ready' | 'error' | 'timeout';

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createPageOpenTrace(started: number) {
  const traceId = randomHex(16);
  const spanId = randomHex(8);
  const spans: Span[] = [];
  let phase = 'browser.navigation_wait';
  let phaseStarted = started;
  let finished = false;
  const unixNano = (time: number): string => (BigInt(Math.round((performance.timeOrigin + time) * 1000)) * 1000n).toString();

  function span(name: string, id: string, start: number, end: number, parentSpanId?: string, result?: Result): Span {
    return {
      traceId, spanId: id, parentSpanId, name, kind: 1,
      startTimeUnixNano: unixNano(start), endTimeUnixNano: unixNano(end),
      events: [], attributes: result ? [{ key: 'blok.open.result', value: { stringValue: result } }] : [],
      droppedAttributesCount: 0, droppedEventsCount: 0, links: [], droppedLinksCount: 0,
      status: { code: result && result !== 'ready' ? 2 : 0 },
    };
  }

  function mark(next: string): void {
    if (finished || phase === next) return;
    const now = performance.now();
    if (spans.length < 32) spans.push(span(phase, randomHex(8), phaseStarted, now, spanId));
    phase = next;
    phaseStarted = now;
  }

  return {
    started,
    traceId,
    get traceparent(): string | undefined {
      return finished ? undefined : `00-${traceId}-${spanId}-01`;
    },
    cancel(): void { finished = true; },
    mark,
    onOpenPhase(event: 'socket_start' | 'socket_open' | 'first_sync_received'): void {
      mark({
        socket_start: 'browser.websocket_handshake',
        socket_open: 'browser.initial_sync',
        first_sync_received: 'browser.apply_and_render',
      }[event]);
    },
    finish(result: Result, version: string): TracePayload | undefined {
      if (finished) return;
      mark('finished');
      finished = true;
      spans.push(span('browser.page_open', spanId, started, performance.now(), undefined, result));
      return {
        resourceSpans: [{
          resource: { attributes: [
            { key: 'service.name', value: { stringValue: 'blok-web' } },
            { key: 'service.version', value: { stringValue: version } },
          ], droppedAttributesCount: 0 },
          scopeSpans: [{ scope: { name: 'blok.page_open' }, spans }],
        }],
      };
    },
  };
}

export type PageOpenTrace = ReturnType<typeof createPageOpenTrace>;
