import type { Agent } from '../../types/api';
import { readSse } from '../../src/agent-models/sse';

/** Only the embedded workspace mounts this listener. Each request samples the live editor. */
export async function serveEditorSelection(
  request: (init: RequestInit) => Promise<Response>,
  selection: Agent['selection'],
  signal: AbortSignal,
): Promise<void> {
  let leaving: ReturnType<typeof selection> | undefined;
  window.addEventListener(
    'blur',
    () => {
      leaving = selection();
    },
    { signal },
  );
  window.addEventListener(
    'focus',
    () => {
      leaving = undefined;
    },
    { signal },
  );
  function snapshot() {
    const live = selection();
    if (
      !live.kind &&
      leaving?.kind &&
      live.stateVector.length === leaving.stateVector.length &&
      live.stateVector.every((value, index) => value === leaving!.stateVector[index])
    )
      return leaving;
    return live;
  }
  let delay = 500;
  while (!signal.aborted) {
    try {
      const response = await request({ method: 'GET', headers: { Accept: 'text/event-stream' }, signal });
      if (!response.headers.get('content-type')?.includes('text/event-stream')) return;
      delay = 500;
      for await (const event of readSse(response, signal)) {
        if (signal.aborted) return;
        const body = JSON.stringify({ id: event.data, selection: snapshot() });
        await request({
          method: 'POST',
          signal,
          body:
            new TextEncoder().encode(body).length > 96 * 1024
              ? JSON.stringify({ id: event.data, tooLarge: true })
              : body,
        });
      }
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status && [401, 403, 404, 405].includes(status)) return;
    }
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, delay);
      signal.addEventListener('abort', finish, { once: true });
    });
    delay = Math.min(delay * 2, 10000);
  }
}
