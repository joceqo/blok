import { createPageOpenTrace, type PageOpenTrace } from './page-open-trace';
import type { CollaborationTransportSignal } from '../../types/configs/blok-config';
import type { EventEvent, ExceptionEvent, ExceptionStackFrame, Faro, MeasurementEvent, Meta, TransportItem } from '@grafana/faro-web-sdk';

const enabled = import.meta.env.VITE_BLOK_BROWSER_OBSERVABILITY === '1' && !('__TAURI_INTERNALS__' in window);
const app = { name: 'blok-web', version: import.meta.env.VITE_BLOK_BUILD_VERSION || 'unknown' };
const exceptionTypes = new Set(['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'EvalError', 'AggregateError']);
const browserFamilies = new Map([
  ['Chrome', 'Chrome'], ['Chrome Mobile', 'Chrome'], ['Chrome Mobile iOS', 'Chrome'],
  ['Chrome WebView', 'Android WebView'], ['Chromium', 'Chromium'],
  ['Edge', 'Edge'], ['Edge Mobile', 'Edge'], ['Firefox', 'Firefox'],
  ['Firefox Mobile', 'Firefox'], ['Firefox iOS', 'Firefox'],
  ['Safari', 'Safari'], ['Mobile Safari', 'Safari'], ['Mobile Safari UI/WKWebView', 'Safari'],
  ['Opera', 'Opera'], ['Opera Mobile', 'Opera'], ['Brave', 'Brave'],
  ['Vivaldi', 'Vivaldi'], ['Samsung Internet', 'Samsung Internet'],
]);
const osFamilies = new Map([
  ['Mac OS', 'macOS'], ['macOS', 'macOS'], ['Windows', 'Windows'], ['Windows Phone', 'Windows'],
  ['Linux', 'Linux'], ['Ubuntu', 'Linux'], ['Debian', 'Linux'], ['Fedora', 'Linux'],
  ['Android', 'Android'], ['iOS', 'iOS'], ['iPadOS', 'iPadOS'],
  ['Chromium OS', 'ChromeOS'], ['Chrome OS', 'ChromeOS'], ['ChromeOS', 'ChromeOS'],
]);

const transportEvent = 'blok_collaboration_transport';
const transportKinds = new Set([
  'ticket_failed', 'socket_start_failed', 'socket_open_timeout', 'control_timeout',
  'sync_timeout', 'socket_closed', 'sync_apply_failed', 'sync_recovered',
]);
const transportStages = new Set(['opening', 'synchronizing', 'connected']);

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

function clientEnvironment(source: Meta): Meta['browser'] {
  const name = browserFamilies.get(source.browser?.name ?? '');
  const os = osFamilies.get(source.os?.name ?? '');
  const version = name ? /^([0-9]{1,3})(?:\.|$)/.exec(source.browser?.version ?? '')?.[1] : undefined;
  const mobile = typeof source.browser?.mobile === 'boolean' ? source.browser.mobile : undefined;

  return name || os || mobile !== undefined ? { name, version, os, mobile } : undefined;
}

export function sanitizeBrowserTelemetry(item: TransportItem): TransportItem | null {
  // Keep approved browser categories while dropping Faro's raw user-agent, URLs and identities.
  const browser = clientEnvironment(item.meta);
  const meta = { app, ...(browser && { browser }) };
  if (item.type === 'trace') {
    const { resourceSpans } = item.payload as Parameters<Faro['api']['pushTraces']>[0];
    const fields = [
      ['browser.name', browser?.name],
      ['browser.version_major', browser?.version],
      ['os.name', browser?.os],
    ];
    const environment = fields.flatMap(([key, value]) =>
      key && value ? [{ key, value: { stringValue: value } }] : []);
    const mobile = browser?.mobile;
    return {
      type: item.type, meta,
      payload: { resourceSpans: resourceSpans?.map(({ resource, ...rest }) => ({
        ...rest,
        resource: {
          ...resource,
          attributes: [
            ...(resource?.attributes ?? []),
            ...environment,
            ...(mobile === undefined ? [] : [{ key: 'browser.mobile', value: { boolValue: mobile } }]),
          ],
          droppedAttributesCount: resource?.droppedAttributesCount ?? 0,
        },
      })) },
    };
  }
  if (item.type === 'event') {
    const { name, timestamp, attributes } = item.payload as EventEvent;
    const { kind, stage, close_code, visibility, trace_id } = attributes ?? {};
    if (name !== transportEvent || !kind || !transportKinds.has(kind) || !stage || !transportStages.has(stage)) return null;
    return {
      type: item.type, meta,
      payload: {
        name, timestamp,
        attributes: {
          kind, stage,
          ...(kind === 'socket_closed' && /^[1-4][0-9]{3}$/.test(close_code ?? '') && { close_code }),
          ...((visibility === 'visible' || visibility === 'hidden') && { visibility }),
          ...(/^[0-9a-f]{32}$/.test(trace_id ?? '') && { trace_id }),
        },
      },
    };
  }
  if (item.type === 'measurement') {
    const { type, timestamp, values, context } = item.payload as MeasurementEvent;
    const duration = values.duration_ms;
    if (!Number.isFinite(duration) || duration < 0) return null;
    if (type === 'blok_page_open' && (context?.origin === 'initial' || context?.origin === 'navigation')
      && (context.result === 'ready' || context.result === 'error' || context.result === 'timeout')) {
      return {
        type: item.type, meta,
        payload: {
          type, timestamp, values: { duration_ms: duration },
          context: { origin: context.origin, result: context.result,
            ...((context.visibility === 'visible' || context.visibility === 'hidden') && { visibility: context.visibility }),
            ...(/^[0-9a-f]{32}$/.test(context.trace_id ?? '') && { trace_id: context.trace_id }),
          },
        },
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

export function startPageOpen(): PageOpenTrace | undefined {
  return enabled ? createPageOpenTrace(performance.now()) : undefined;
}

function finishPageOpen(trace: PageOpenTrace, origin: 'initial' | 'navigation', result: 'ready' | 'error' | 'timeout'): void {
  const payload = trace.finish(result, app.version);
  if (!payload) return;
  // A hidden tab freezes requestAnimationFrame, so `ready` waits for the user to come back
  // and `timeout` may fire on a page that painted long ago. Without this the duration is unreadable.
  measure('blok_page_open', performance.now() - trace.started, {
    origin, result, visibility: document.visibilityState, trace_id: trace.traceId,
  });
  faro?.api.pushTraces(payload);
}

function measure(type: string, duration: number, context: Record<string, string>): void {
  faro?.api.pushMeasurement({ type, values: { duration_ms: Math.round(duration) } }, { context, skipDedupe: true });
}

export function reportPageOpenError(
  trace: PageOpenTrace | undefined,
  origin: 'initial' | 'navigation',
  error: unknown,
): void {
  if (!trace) return;
  finishPageOpen(trace, origin, 'error');
  if (error instanceof Error) faro?.api.pushError(error);
}

export function collaborationTransportReporter(trace: PageOpenTrace | undefined) {
  if (!enabled) return;
  return ({ kind, stage, closeCode }: CollaborationTransportSignal): void => {
    faro?.api.pushEvent(transportEvent, {
      kind, stage, visibility: document.visibilityState,
      ...(closeCode !== undefined && { close_code: String(closeCode) }),
      ...(trace?.traceparent && { trace_id: trace.traceId }),
    }, 'blok', { skipDedupe: true });
  };
}

export const reportRowPageShown = enabled
  ? (duration: number, mode: 'side' | 'center' | 'full'): void => measure('blok_row_page_open', duration, { mode })
  : undefined;

/** Wait for the editor's loading handoff as isReady alone precedes remote sync. */
export function observePageOpen(
  holder: HTMLElement,
  trace: PageOpenTrace | undefined,
  origin: 'initial' | 'navigation',
  remote: boolean,
  isCurrent: () => boolean,
): (() => void) | undefined {
  if (!trace) return;
  const opening = trace;
  const editor = holder.querySelector('[data-blok-editor]');
  if (!editor) return;

  const observer = new MutationObserver(() => check());
  const timeout = window.setTimeout(() => finish('timeout'), Math.max(0, 30_000 - (performance.now() - opening.started)));
  let cancelled = false;
  let scheduled = false;

  function stop(): void {
    cancelled = true;
    opening.cancel();
    observer.disconnect();
    window.clearTimeout(timeout);
  }

  function finish(result: 'ready' | 'error' | 'timeout'): void {
    if (!cancelled && isCurrent()) finishPageOpen(opening, origin, result);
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
