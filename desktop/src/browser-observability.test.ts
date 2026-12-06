import { expect, it } from 'vitest';
import { TransportItemType, type TransportItem } from '@grafana/faro-web-sdk';
import { sanitizeBrowserTelemetry } from './browser-observability';

it('removes document URLs, identities, arbitrary context and raw error messages', () => {
  const event: TransportItem = {
    type: TransportItemType.EXCEPTION,
    meta: { page: { url: '/?page=private' }, user: { email: 'private@example.test' } },
    payload: {
      type: 'TypeError', timestamp: '2026-11-30T10:00:00Z', value: 'private',
      stacktrace: { frames: [
        { filename: location.origin + '/assets/index-abc.js?ticket=private', function: 'private', lineno: 25, colno: 4 },
        { filename: 'https://external.example/assets/index.js', function: 'private' },
      ] },
    },
  };
  const safe = sanitizeBrowserTelemetry(event);

  expect(JSON.stringify(safe)).not.toContain('private');
  expect(safe?.payload).toMatchObject({
    value: 'TypeError',
    stacktrace: { frames: [{ filename: '/assets/index-abc.js', function: '', lineno: 25, colno: 4 }] },
  });
  expect(safe?.meta).toHaveProperty('app.name', 'blok-web');
});

it('accepts only the Blok timing fields', () => {
  const event: TransportItem = {
    type: TransportItemType.MEASUREMENT,
    meta: {},
    payload: {
      type: 'blok_page_open', timestamp: '2026-11-30T10:00:00Z', values: { duration_ms: 120, surprise: 42 },
      context: { origin: 'initial', result: 'ready', title: 'private' },
    },
  };

  expect(sanitizeBrowserTelemetry(event)?.payload).toEqual({
    type: 'blok_page_open', timestamp: '2026-11-30T10:00:00Z',
    values: { duration_ms: 120 }, context: { origin: 'initial', result: 'ready' },
  });
  expect(sanitizeBrowserTelemetry({
    ...event, payload: { ...event.payload, type: 'custom' },
  })).toBeNull();
});

it('keeps coarse browser and OS details in logs and traces', () => {
  const originalMeta = {
    browser: {
      name: 'Mobile Safari', version: '18.4.2', mobile: true,
      userAgent: 'private user agent', viewportWidth: '390',
    },
    os: { name: 'iOS', version: '18.4.1' },
    device: { model_identifier: 'private model' },
  };
  const event: TransportItem = {
    type: TransportItemType.TRACE,
    meta: originalMeta,
    payload: { resourceSpans: [{ scopeSpans: [] }] },
  };
  const trace = sanitizeBrowserTelemetry(event);

  expect(trace?.meta).toEqual({
    app: { name: 'blok-web', version: 'unknown' },
    browser: { name: 'Safari', version: '18', os: 'iOS', mobile: true },
  });
  expect(trace?.payload).toMatchObject({ resourceSpans: [{ resource: { attributes: [
    { key: 'browser.name', value: { stringValue: 'Safari' } },
    { key: 'browser.version_major', value: { stringValue: '18' } },
    { key: 'os.name', value: { stringValue: 'iOS' } },
    { key: 'browser.mobile', value: { boolValue: true } },
  ] } }] });
  expect(JSON.stringify(trace)).not.toMatch(/private|18\.4|390/);

  expect(sanitizeBrowserTelemetry({
    ...event, meta: { browser: { name: 'custom private browser', version: '1.2.3' }, os: { name: 'custom private OS' } },
  })?.meta).toEqual({ app: { name: 'blok-web', version: 'unknown' } });
});

it('keeps a collaboration close code and strips the close reason and endpoint', () => {
  const traceId = 'a'.repeat(32);
  const event: TransportItem = {
    type: TransportItemType.EVENT,
    meta: { page: { url: '/?page=private' } },
    payload: {
      name: 'blok_collaboration_transport',
      timestamp: '2026-11-30T10:00:00Z',
      attributes: {
        kind: 'socket_closed', stage: 'opening', close_code: '1006',
        visibility: 'visible', trace_id: traceId, reason: 'private', url: 'wss://private.test',
      },
    },
  };

  expect(sanitizeBrowserTelemetry(event)?.payload).toMatchObject({
    attributes: { kind: 'socket_closed', stage: 'opening', close_code: '1006', visibility: 'visible', trace_id: traceId },
  });
  expect(JSON.stringify(sanitizeBrowserTelemetry(event))).not.toContain('private');
  expect(sanitizeBrowserTelemetry({
    ...event, payload: { ...event.payload, name: 'custom' },
  })).toBeNull();
});

it('keeps the page visibility on a page open and drops any other value', () => {
  const event: TransportItem = {
    type: TransportItemType.MEASUREMENT,
    meta: {},
    payload: {
      type: 'blok_page_open', timestamp: '2026-11-30T10:00:00Z', values: { duration_ms: 120 },
      context: { origin: 'initial', result: 'timeout', visibility: 'hidden' },
    },
  };

  expect(sanitizeBrowserTelemetry(event)?.payload).toHaveProperty('context.visibility', 'hidden');
  expect(sanitizeBrowserTelemetry({
    ...event, payload: { ...event.payload, context: { origin: 'initial', result: 'ready', visibility: 'private' } },
  })?.payload).not.toHaveProperty('context.visibility');
});
