import { afterEach, expect, it, vi } from 'vitest';
import { readJsonEvents } from '../../src/agent-models/sse';
import { nativeEditorStream, negotiatedEditorResponse } from './editor-response-stream';
import { pageEditorAssistant } from './editor-assistant';

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

it('delivers native bytes in order before completion and accounts for usage once', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', { transformCallback: () => 1 });
  const usage = vi.fn(async () => {});
  let send!: (chunk: number[] | null) => void;
  const signal = new AbortController().signal;
  const response = nativeEditorStream(
    async (channel) => {
      send = (chunk) => channel.onmessage(chunk);
    },
    signal,
    usage,
  );
  const events = readJsonEvents(response, signal, 'test');
  const frame = (data: unknown) => new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n');
  const bytes = frame({ type: 'response.function_call_arguments.delta', delta: 'é' });
  const split = bytes.indexOf(0xc3) + 1;
  send([...bytes.slice(0, split)]);
  send([...bytes.slice(split)]);
  expect((await events.next()).value).toMatchObject({ delta: 'é' });
  expect(usage).not.toHaveBeenCalled();
  const final = { status: 'completed', output: [], usage: { total_tokens: 5 } };
  send([...frame({ type: 'response.completed', response: final })]);
  send(null);
  expect((await events.next()).value).toMatchObject({ response: final });
  expect((await events.next()).done).toBe(true);
  expect(usage).toHaveBeenCalledExactlyOnceWith(final);
});

it('reads the terminal response from an older JSON server', async () => {
  const result = { status: 'completed', output: [] };
  const source = await negotiatedEditorResponse(Response.json(result));
  const stream = readJsonEvents(source, new AbortController().signal, 'test');
  expect((await stream.next()).value).toEqual({ type: 'response.completed', response: result });
  await stream.return(undefined);
});

it('draws partial arguments but cannot execute a call from a truncated response', async () => {
  const stream = [
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'function_call', call_id: 'one', name: 'blok_execute' },
    },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"commands":[]}' },
    { type: 'response.output_item.done', output_index: 0, item: { arguments: '{"commands":[]}' } },
  ]
    .map((e) => 'data: ' + JSON.stringify(e) + '\n\n')
    .join('');
  const client = {
    available: true,
    config: vi.fn().mockResolvedValue({ effective: { source: 'personal', model: 'gpt-test' } }),
    editorStream: vi.fn(async () => new Response(stream)),
    editorRespond: vi.fn(),
  };
  const page = pageEditorAssistant(
    client,
    () => true,
    () => null,
  );
  const onStream = vi.fn();
  const req = {
    system: '',
    messages: [{ role: 'user' as const, content: 'edit' }],
    signal: new AbortController().signal,
    tools: [],
    onStream,
  };
  await expect(page.agent!.assistant!.model(req)).rejects.toThrow();
  expect(onStream.mock.calls.map(([event]) => event.type)).toEqual(['tool_start', 'tool_input']);
});

it('cancels the native command while the WebView is waiting for the next bytes', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', { transformCallback: () => 1 });
  const gate = new AbortController();
  let running!: AbortSignal;
  const response = nativeEditorStream(
    async (_, signal) => {
      running = signal;
    },
    gate.signal,
    vi.fn(),
  );
  const reader = response.body!.getReader();
  const pending = reader.read();
  gate.abort();
  await expect(pending).resolves.toMatchObject({ done: true });
  expect(running.aborted).toBe(true);
});
