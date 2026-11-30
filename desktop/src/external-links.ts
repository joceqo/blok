import { nativeBridge } from './native-runtime';

/** Schemes the system browser knows how to take over. */
const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/**
 * The absolute destination a `window.open(url, target)` call should hand to the
 * system browser, or `undefined` when the call is not a new-window navigation
 * the shell has to relay — a same-window navigation, or an href no browser
 * would follow (`javascript:`, `data:`…).
 * @param url - the first argument of the `window.open` call
 * @param target - its window name; absent means a new window, like `_blank`
 */
export function externalDestination(url?: string | URL, target?: string): string | undefined {
  if (url === undefined || url === '') return undefined;
  if (target !== undefined && target !== '' && target !== '_blank') return undefined;
  const resolved = parsed(url);
  return resolved && EXTERNAL_SCHEMES.has(resolved.protocol) ? resolved.href : undefined;
}

function parsed(url: string | URL): URL | undefined {
  try { return new URL(String(url), window.location.href); }
  catch { return undefined; }
}

/**
 * Routes new-window navigations to the system browser.
 *
 * The Tauri webview swallows `window.open`: it answers null and nothing opens,
 * so clicking a link inside a page did nothing at all. Relaying it to the host
 * is the one place that covers every caller — the editor's own link click, a
 * workspace invitation, anything else that spawns a tab.
 */
export function installExternalLinkOpener(): void {
  const bridge = nativeBridge();
  if (!bridge) return;
  const inWebview = window.open.bind(window);
  window.open = (url?: string | URL, target?: string, features?: string): Window | null => {
    const destination = externalDestination(url, target);
    if (destination === undefined) return inWebview(url, target, features);
    // A refusal from the host leaves the page as it was: the link is still there to retry.
    void bridge.invoke('open_external', { url: destination }).catch(() => { /* nothing to show */ });
    return null;
  };
}
