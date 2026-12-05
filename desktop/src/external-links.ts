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
  installAnchorOpener();
}

/**
 * Routes clicks on real `target="_blank"` anchors to the system browser.
 *
 * Patching `window.open` is not enough: a user clicking an anchor never calls
 * it. The webview handles that navigation itself and Tauri swallows it, so the
 * click did nothing at all — this is what a database's Source cell hit.
 *
 * Only `_blank` is relayed. A same-window link is the app navigating inside
 * itself, and must stay in the window.
 */
function installAnchorOpener(): void {
  document.addEventListener('click', (event) => {
    // Read the bridge per click, not once: a page that is not native any more
    // must leave the click alone.
    const bridge = nativeBridge();
    const target = event.target;
    const anchor = target instanceof Element ? target.closest('a') : null;

    if (!bridge || anchor === null || event.defaultPrevented || event.button !== 0) return;
    if (anchor.target !== '_blank') return;

    // The raw attribute, so `javascript:` and friends are still refused — the
    // `href` property would have resolved them into something that looks safe.
    const destination = externalDestination(anchor.getAttribute('href') ?? undefined, '_blank');

    if (destination === undefined) return;
    // Nothing would happen otherwise, but a swallowed navigation still blurs the caret.
    event.preventDefault();
    void bridge.invoke('open_external', { url: destination }).catch(() => { /* nothing to show */ });
  }, true);
}
