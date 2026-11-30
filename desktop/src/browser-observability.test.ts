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
