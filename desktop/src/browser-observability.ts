import type { ExceptionEvent, ExceptionStackFrame, Faro, MeasurementEvent, TransportItem } from '@grafana/faro-web-sdk';

const enabled = import.meta.env.VITE_BLOK_BROWSER_OBSERVABILITY === '1' && !('__TAURI_INTERNALS__' in window);
const app = { name: 'blok-web', version: import.meta.env.VITE_BLOK_BUILD_VERSION || 'unknown' };
const exceptionTypes = new Set(['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'EvalError', 'AggregateError']);
let faro: Faro | undefined;

function safeFrame(frame: ExceptionStackFrame): ExceptionStackFrame[] {
  try {
    const url = new URL(frame.filename, location.origin);
    if (url.origin !== location.origin || !/^\/assets\/[\w.-]+\.m?js$/.test(url.pathname)) return [];
    return [{ filename: url.pathname, function: '', lineno: frame.lineno, colno: frame.colno }];
  } catch {
    return [];
  }
}

export function sanitizeBrowserTelemetry(item: TransportItem): TransportItem | null {
  // Faro's default page metadata includes the full URL. Keep only our build metadata.
  const meta = { app };
  if (item.type === 'measurement') {
    const { type, timestamp, values, context } = item.payload as MeasurementEvent;
    const duration = values.duration_ms;
    if (!Number.isFinite(duration) || duration < 0) return null;
    if (type === 'blok_page_open' && (context?.origin === 'initial' || context?.origin === 'navigation')
      && (context.result === 'ready' || context.result === 'error' || context.result === 'timeout')) {
      return {
        type: item.type, meta,
        payload: { type, timestamp, values: { duration_ms: duration }, context: { origin: context.origin, result: context.result } },
      };
    }
    if (type === 'blok_row_page_open' && (context?.mode === 'side' || context?.mode === 'center' || context?.mode === 'full')) {
      return { type: item.type, meta, payload: { type, timestamp, values: { duration_ms: duration }, context: { mode: context.mode } } };
    }
    return null;
  }
  if (item.type !== 'exception') return null;

  const error = item.payload as ExceptionEvent;
  const type = exceptionTypes.has(error.type) ? error.type : 'Error';
  const frames = error.stacktrace?.frames.flatMap(safeFrame).slice(0, 16) ?? [];
  const first = frames[0];
  const fingerprint = first && `${type}:${first.filename}:${first.lineno}:${first.colno}`;
  return {
    type: item.type,
    meta,
    payload: { timestamp: error.timestamp, type, value: type, fingerprint, stacktrace: { frames } },
  };
}

export async function startBrowserObservability(): Promise<void> {
  if (!enabled) return;
  const { ErrorsInstrumentation, initializeFaro } = await import('@grafana/faro-web-sdk');
  faro = initializeFaro({
    url: '/_blok/telemetry',
    app,
    isolate: true,
    instrumentations: [new ErrorsInstrumentation()],
    sessionTracking: { enabled: false },
    beforeSend: sanitizeBrowserTelemetry,
  });
}

export function browserTimingStart(): number | undefined {
  return enabled ? performance.now() : undefined;
}

function measure(type: string, duration: number, context: Record<string, string>): void {
  faro?.api.pushMeasurement({ type, values: { duration_ms: Math.round(duration) } }, { context, skipDedupe: true });
}

export function reportPageOpenError(
  started: number | undefined,
  origin: 'initial' | 'navigation',
  error: unknown,
): void {
  if (started === undefined) return;
  measure('blok_page_open', performance.now() - started, { origin, result: 'error' });
  if (error instanceof Error) faro?.api.pushError(error);
}

export const reportRowPageShown = enabled
  ? (duration: number, mode: 'side' | 'center' | 'full'): void => measure('blok_row_page_open', duration, { mode })
  : undefined;

/** Wait for the editor's loading handoff as isReady alone precedes remote sync. */
export function observePageOpen(
  holder: HTMLElement,
  started: number | undefined,
  origin: 'initial' | 'navigation',
  remote: boolean,
  isCurrent: () => boolean,
): (() => void) | undefined {
  if (started === undefined) return;
  const began = started;
  const editor = holder.querySelector('[data-blok-editor]');
  if (!editor) return;

  const observer = new MutationObserver(() => check());
  const timeout = window.setTimeout(() => finish('timeout'), Math.max(0, 30_000 - (performance.now() - began)));
  let cancelled = false;
  let scheduled = false;

  function stop(): void {
    cancelled = true;
    observer.disconnect();
    window.clearTimeout(timeout);
  }

  function finish(result: 'ready' | 'error' | 'timeout'): void {
    if (!cancelled && isCurrent()) measure('blok_page_open', performance.now() - began, { origin, result });
    stop();
  }

  const check = (): void => {
    if (!isCurrent()) {
      stop();
      return;
    }
    const status = editor.getAttribute('data-blok-collab');
    if (remote && status === 'error') {
      finish('error');
    } else if ((!remote || status === 'connected') && !editor.hasAttribute('aria-busy') && !scheduled) {
      scheduled = true;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (cancelled) return;
        if (!editor.hasAttribute('aria-busy') && (!remote || editor.getAttribute('data-blok-collab') === 'connected')) {
          finish('ready');
        } else {
          scheduled = false;
          check();
        }
      }));
    }
  };

  observer.observe(editor, { attributes: true, attributeFilter: ['aria-busy', 'data-blok-collab'] });
  check();
  return stop;
}
