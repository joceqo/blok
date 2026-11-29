/**
 * TEMPORARY — streams the renderer's console to a local collector so a failure
 * can be read without an inspector. Remove once the cause is known.
 */
const ENDPOINT = 'http://127.0.0.1:7788/log';

function send(level: string, args: unknown[]): void {
  try {
    const text = args.map((value) => {
      if (typeof value === 'string') return value;
      if (value instanceof Error) return `${value.name}: ${value.message} | ${value.stack?.split('\n').slice(0, 6).join(' ⏎ ') ?? ''}`;
      try { return JSON.stringify(value); } catch { return String(value); }
    }).join(' ');
    navigator.sendBeacon(ENDPOINT, new Blob([`[${level}] ${text}`], { type: 'text/plain' }));
  } catch { /* the collector is optional */ }
}

export function installDiagnosticRelay(): void {
  for (const level of ['log', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]): void => { send(level, args); original(...args); };
  }
  window.addEventListener('error', (event) => send('window.error', [event.message, `${event.filename}:${event.lineno}`, event.error]));
  window.addEventListener('unhandledrejection', (event) => send('unhandled', [event.reason]));
  // Every request the renderer makes, so a failing AI call shows its status.
  const nativeFetch = window.fetch;
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const url = String(args[0] instanceof Request ? args[0].url : args[0]);
    try {
      const res = await nativeFetch(...args);
      if (!res.ok) send('http', [`${res.status} ${url}`, (await res.clone().text().catch(() => '')).slice(0, 400)]);
      return res;
    } catch (error) { send('http.failed', [url, error]); throw error; }
  };
  send('relay', ['installé', location.href]);
}
