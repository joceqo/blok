// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest';
import { propagation, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import { traceAdmission } from './open-trace.ts';

const exported = new InMemorySpanExporter();
let provider: NodeTracerProvider;
const parent = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;

beforeEach(() => {
  // register() also installs the W3C propagator, without which no traceparent extracts.
  provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exported)] });
  provider.register();
});

afterEach(async () => {
  exported.reset();
  trace.disable();
  propagation.disable();
  await provider.shutdown();
});

it('names the document an admission opened, so a slow open points at a page', async () => {
  const admission = traceAdmission(parent, 1, 2, 'page-42');
  admission?.span.end();
  await provider.forceFlush();

  const admitted = exported.getFinishedSpans().find(span => span.name === 'room.admission');

  expect(admitted?.attributes['blok.room.document_id']).toBe('page-42');
});
