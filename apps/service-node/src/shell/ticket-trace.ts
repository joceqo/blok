import { context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, TraceFlags, trace } from '@opentelemetry/api';

const tracer = trace.getTracer('blok.ticket');

export async function traceTicket(parent: string | undefined, mint: (traceparent?: string) => Promise<Response>): Promise<Response> {
  if (!parent) return mint();
  const incoming = propagation.extract(ROOT_CONTEXT, { traceparent: parent });
  const browser = trace.getSpanContext(incoming);
  if (!browser || !(browser.traceFlags & TraceFlags.SAMPLED)) return mint();
  return tracer.startActiveSpan('ticket.issue', { kind: SpanKind.SERVER }, incoming, async (span) => {
    try {
      const response = await mint(`00-${browser.traceId}-${browser.spanId}-01`);
      span.setAttribute('http.response.status_code', response.status);
      if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      return response;
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

export async function traceTicketStep<T>(name: string, action: () => Promise<T>): Promise<T> {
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
