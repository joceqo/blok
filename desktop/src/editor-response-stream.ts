import { Channel } from '@tauri-apps/api/core';
import { readJsonEvents } from '../../src/agent-models/sse';

export async function negotiatedEditorResponse(response: Response): Promise<Response> {
  if (/^text\/event-stream\b/i.test(response.headers.get('content-type') ?? '')) return response;
  // A server from before previews still returns one validated JSON response.
  const result = await response.json();
  return new Response(
    'data: ' + JSON.stringify({ type: 'response.' + result.status, response: result }) + '\n\n',
  );
}

type Invoke = (channel: Channel<number[] | null>, signal: AbortSignal) => Promise<unknown>;

export function nativeEditorStream(
  invoke: Invoke,
  signal: AbortSignal,
  usage: (response: Record<string, unknown>) => Promise<void>,
): Response {
  const stop = new AbortController();
  const running = AbortSignal.any([signal, stop.signal]);
  const bytes = new ReadableStream<Uint8Array>({
    start(controller) {
      const channel = new Channel<number[] | null>();
      channel.onmessage = (chunk) => {
        if (!running.aborted) {
          if (chunk === null) controller.close();
          else controller.enqueue(Uint8Array.from(chunk));
        }
      };
      void invoke(channel, running).catch((error) => controller.error(error));
    },
    cancel() {
      stop.abort();
    },
  });
  const events = readJsonEvents(bytes, running, 'OpenAI');
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await events.next();
          if (next.done) {
            controller.close();
            return;
          }
          const event = next.value;
          if (
            (event.type === 'response.completed' || event.type === 'response.incomplete') &&
            event.response &&
            typeof event.response === 'object'
          ) {
            await usage(event.response as Record<string, unknown>);
          }
          controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
        } catch (error) {
          controller.error(error);
          stop.abort();
        }
      },
      async cancel() {
        stop.abort();
        await events.return(undefined);
      },
    }),
  );
}
