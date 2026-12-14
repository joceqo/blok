import { object } from './ai-editor.ts';

type Json = Record<string, unknown>;
export type EmitEditorEvent = (event: Json) => Promise<void>;

/** Only announced, offered editor calls may preview. Final validation stays at the route. */
export async function readEditorStream(
  body: ReadableStream<Uint8Array>,
  offered: Set<string>,
  emit: EmitEditorEvent,
): Promise<Json> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const announced = new Set<number>();
  let bytes = 0;
  let pending = '';
  let data: string[] = [];
  async function consume(line: string): Promise<Json | undefined> {
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    if (line || !data.length) return;
    const raw = data.join('\n');
    data = [];
    if (raw === '[DONE]') return;
    const event: unknown = JSON.parse(raw);
    if (!object(event)) throw new Error('Invalid stream');
    const { type, output_index: index, item } = event;
    if (type === 'error' || type === 'response.failed') throw new Error('Editor request failed');
    if ((type === 'response.completed' || type === 'response.incomplete') && object(event.response))
      return event.response;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return;
    if (
      type === 'response.output_item.added' &&
      object(item) &&
      item.type === 'function_call' &&
      typeof item.name === 'string' &&
      offered.has(item.name) &&
      typeof item.call_id === 'string'
    ) {
      announced.add(index);
      await emit({
        type,
        output_index: index,
        item: { type: item.type, name: item.name, call_id: item.call_id },
      });
    } else if (
      announced.has(index) &&
      type === 'response.function_call_arguments.delta' &&
      typeof event.delta === 'string'
    ) {
      await emit({ type, output_index: index, delta: event.delta });
    } else if (type === 'response.output_item.done' && announced.delete(index) && object(item)) {
      await emit({ type, output_index: index, item: { arguments: item.arguments } });
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read();
      bytes += value?.length ?? 0;
      if (bytes > 2 * 1024 * 1024) throw new Error('Editor stream too large');
      const lines = (pending + decoder.decode(value, { stream: !done })).split('\n');
      pending = done ? '' : (lines.pop() ?? '');
      if (done) lines.push('');
      for (const line of lines) {
        const result = await consume(line.replace(/\r$/, ''));
        if (result) return result;
      }
      if (done) throw new Error('Incomplete editor stream');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
