import { context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';

const tracer = trace.getTracer('blok.room');

export function traceAdmission(parent: string | undefined, started: number, authorized: number, documentId: string) {
  if (!parent) return;
  const incoming = propagation.extract(ROOT_CONTEXT, { traceparent: parent });
  if (!trace.getSpanContext(incoming)) return;
  // The browser side of a page-open trace carries no document, so a slow or failed open
  // is unattributable without this: the room is the only party that knows which page it was.
  const span = tracer.startSpan('room.admission', {
    kind: SpanKind.SERVER, startTime: started, attributes: { 'blok.room.document_id': documentId },
  }, incoming);
  const active = trace.setSpan(incoming, span);
  tracer.startSpan('room.authorize', { startTime: started }, active).end(authorized);
  return { span, active };
}

export async function traceRoomStep<T>(name: string, action: () => Promise<T> | T): Promise<T> {
  if (!trace.getSpan(context.active())?.isRecording()) return action();
  return tracer.startActiveSpan(name, async (span) => {
    try {
      return await action();
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Only the first reply belongs to the page-open trace, regardless of later resyncs. */
export function traceInitialSync(parent: string | undefined, send: () => void): void {
  if (!parent) return send();
  const incoming = propagation.extract(ROOT_CONTEXT, { traceparent: parent });
  if (!trace.getSpanContext(incoming)) return send();
  const span = tracer.startSpan('room.initial_state', {}, incoming);
  try {
    send();
  } catch (error) {
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}
