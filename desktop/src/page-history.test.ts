import { afterEach, expect, it, vi } from 'vitest';
import { openPageHistory } from './page-history';

afterEach(() => {
  document.querySelector<HTMLButtonElement>('[data-navigation-close]')?.click();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const base = 'http://localhost/api/blok/sync/doc/history';

/** A history server whose versions are the ones the test cares about. */
function serve(versions: Array<Record<string, unknown>>) {
  const calls: string[] = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(base.length);
    calls.push(path);
    if (!path) return Response.json({ versions });
    if (path.endsWith('preview')) return Response.json({ expectRevision: 'a:1', fits: true, guards: [] });
    if (path.endsWith('restore')) {
      const headers = new Headers(init.headers);
      expect(headers.get('if-match')).toBe('"a:1"');
      expect(headers.get('blok-idempotency-key')).toBeTruthy();
      return new Response(null, { status: 204 });
    }
    return Response.json({
      blocks: [{ id: 'a', type: 'paragraph', data: { text: 'Texte ' + path.replace(/\//g, '') } }],
    });
  });
  vi.stubGlobal('fetch', request);
  return calls;
}

const open = (editable = true) => openPageHistory({
  base, title: 'Plan', ticket: async () => 'fresh', editable: () => editable, flush: async () => {},
});

const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[data-history-version]')];
const groups = () => [...document.querySelectorAll('[data-history-day]')].map(node => node.textContent ?? '');

it('files the versions under the day they were saved, and shows only the hour on each', async () => {
  // A full timestamp on every row repeats the date dozens of times; the day
  // heading carries it once, so the eye runs down hours instead.
  vi.setSystemTime(new Date('2026-11-29T18:00:00'));
  serve([
    { lineage: 'a', sequence: 3, savedAt: new Date('2026-11-29T16:04:00').getTime() },
    { lineage: 'a', sequence: 2, savedAt: new Date('2026-11-29T09:12:00').getTime() },
    { lineage: 'a', sequence: 1, savedAt: new Date('2026-11-28T21:30:00').getTime() },
    { lineage: 'a', sequence: 0, savedAt: null },
  ]);
  open();
  await vi.waitFor(() => expect(rows()).toHaveLength(4));

  expect(groups()).toEqual(["Aujourd’hui", 'Hier', 'Version initiale']);
  expect(rows()[0].textContent).toContain('16:04');
  expect(rows()[0].textContent).not.toContain('2026');
  expect(rows()[0].textContent).toContain('Version actuelle');
  expect(rows()[3].textContent).toContain('Version initiale');
  // No <select> anywhere: the list IS the control.
  expect(document.querySelector('[data-desktop-history] select')).toBeNull();
});

it('names who wrote each version, agents included, and says on whose behalf', async () => {
  // The server has always sent `actors` and `actorKinds`; only the client
  // ignored them. A version with no name attached simply shows none.
  serve([
    { lineage: 'a', sequence: 3, savedAt: Date.now(), actors: ['alice', 'bob'] },
    { lineage: 'a', sequence: 2, savedAt: Date.now(), actors: ['agent:bob:cursor'],
      actorKinds: [{ id: 'agent:bob:cursor', kind: 'agent', onBehalfOf: 'bob' }] },
    { lineage: 'a', sequence: 1, savedAt: Date.now(), actors: [''] },
    { lineage: 'a', sequence: 0, savedAt: null },
  ]);
  open();
  await vi.waitFor(() => expect(rows()).toHaveLength(4));

  expect(rows()[0].textContent).toContain('alice, bob');
  expect(rows()[1].textContent).toContain('bob');
  expect(rows()[1].textContent).toContain('agent');
  // An empty actor is not a name: nothing is claimed.
  expect(rows()[2].querySelector('[data-history-actors]')).toBeNull();
  expect(rows()[3].querySelector('[data-history-actors]')).toBeNull();
});

it('marks the version being read without painting it blue', async () => {
  serve([
    { lineage: 'a', sequence: 1, savedAt: Date.now() },
    { lineage: 'a', sequence: 0, savedAt: null },
  ]);
  open();
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  expect(rows()[0].getAttribute('aria-current')).toBe('true');
  expect(rows()[1].getAttribute('aria-current')).toBeNull();

  rows()[1].click();
  await vi.waitFor(() => expect(rows()[1].getAttribute('aria-current')).toBe('true'));
  expect(rows()[0].getAttribute('aria-current')).toBeNull();
});

it.each([false, true])(
  'shows a read-only version preview and enforces the current restore capability (%s)',
  async (editable) => {
    const calls = serve([
      { lineage: 'a', sequence: 1, savedAt: 1 },
      { lineage: 'a', sequence: 0, savedAt: null },
    ]);
    open(editable);
    const preview = document.querySelector('[data-history-preview]')!;
    await vi.waitFor(() => expect(preview.textContent).toContain('Texte a1'));
    rows()[1].click();
    await vi.waitFor(() => expect(preview.textContent).toContain('Texte a0'));
    const button = document.querySelector<HTMLButtonElement>('[data-history-actions] button');
    if (editable) {
      expect(button).not.toBeNull();
      button!.click();
      await vi.waitFor(() => expect(document.querySelector('[data-desktop-history]')).toBeNull());
      expect(calls).toContain('/a/0/restore');
    } else {
      expect(button).toBeNull();
      expect(calls).not.toContain('/a/0/restore/preview');
    }
  },
);

it('never squeezes the version text under « Modifications de cette version »', async () => {
  // The reader is a fixed-height flex column that scrolls. WebKit shrank the preview
  // below its text, which then ran under the changes summary.
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const css = readFileSync(join(process.cwd(), 'src/page-history.css'), 'utf8');
  expect(css).toMatch(/\[data-history-reader\]\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/);
});
