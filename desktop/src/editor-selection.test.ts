import { expect, it } from 'vitest';
import { serveEditorSelection } from './editor-selection';

it.each([true, false])(
  'retains a blurred range only while its document version matches (%s)',
  async (matches) => {
    const abort = new AbortController();
    let http!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        http = controller;
      },
    });
    const selected = { kind: 'text' as const, blockIds: ['p1'], text: 'selected text', stateVector: [1] };
    let active = true;
    let samples = 0;
    const current = { blockIds: [], text: '', stateVector: [matches ? 1 : 2] };
    const replies: unknown[] = [];
    const listening = serveEditorSelection(
      async (init) => {
        if (init.method === 'GET')
          return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
        replies.push(JSON.parse(String(init.body)));
        abort.abort();
        return new Response(null, { status: 204 });
      },
      () => {
        samples++;
        return active ? selected : current;
      },
      abort.signal,
    );
    expect(samples).toBe(0);
    window.dispatchEvent(new Event('blur'));
    active = false;
    http.enqueue(new TextEncoder().encode('data: requested\n\n'));
    await listening;
    expect(replies).toEqual([{ id: 'requested', selection: matches ? selected : current }]);
    window.dispatchEvent(new Event('blur'));
    expect(samples).toBe(2);
  },
);
