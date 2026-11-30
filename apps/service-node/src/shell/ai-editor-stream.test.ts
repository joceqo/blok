import { expect, it } from 'vitest';
import { readEditorStream } from './ai-editor-stream.ts';

it('publishes a tool delta before the upstream completes and keeps usage in the terminal response', async () => {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      writer = c;
    },
  });
  const encode = (event: unknown) => new TextEncoder().encode('data: ' + JSON.stringify(event) + '\r\n\r\n');
  const seen: unknown[] = [];
  const final = readEditorStream(source, new Set(['blok_execute']), async (event) => {
    seen.push(event);
  });
  writer.enqueue(
    encode({
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'function_call', name: 'blok_execute', call_id: 'abc' },
    }),
  );
  writer.enqueue(
    encode({ type: 'response.function_call_arguments.delta', output_index: 0, delta: 'bonjour' }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(seen).toHaveLength(2);
  const response = { status: 'completed', output: [], usage: { output_tokens: 7 } };
  writer.enqueue(encode({ type: 'response.completed', response }));
  writer.close();
  expect(await final).toEqual(response);
});

it('drops reasoning and unoffered tool arguments and rejects a truncated stream', async () => {
  const frames = [
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'function_call', name: 'unknown', call_id: 'bad' },
    },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: 'unoffered' },
    { type: 'response.reasoning_text.delta', output_index: 1, delta: 'private' },
  ];
  const source = new Response(frames.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  const seen: unknown[] = [];
  await expect(
    readEditorStream(source.body!, new Set(['blok_execute']), async (event) => {
      seen.push(event);
    }),
  ).rejects.toThrow(/incomplete/i);
  expect(seen).toEqual([]);
});
