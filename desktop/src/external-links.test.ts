import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { externalDestination, installExternalLinkOpener } from './external-links';

type Bridge = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
type NativeWindow = Window & { __TAURI_INTERNALS__?: Bridge };

const invoke = vi.fn<Bridge['invoke']>();
let nativeOpen: ReturnType<typeof vi.fn>;

function goNative(): void {
  (window as NativeWindow).__TAURI_INTERNALS__ = { invoke };
}

beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockResolvedValue(undefined);
  nativeOpen = vi.fn(() => null);
  // Le webview Tauri avale window.open : il rend null sans rien ouvrir.
  window.open = nativeOpen as unknown as typeof window.open;
});

afterEach(() => {
  delete (window as NativeWindow).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('clicking a link in the desktop app', () => {
  // Le webview n'ouvre rien tout seul : sans ce relais, un clic sur un lien
  // d'une page ne fait absolument rien.
  it('hands an external link to the system browser', () => {
    goNative();
    installExternalLinkOpener();

    window.open('https://plane.nexenture.fr/nexenture/projects/1', '_blank');

    expect(invoke).toHaveBeenCalledWith('open_external', { url: 'https://plane.nexenture.fr/nexenture/projects/1' });
    expect(nativeOpen).not.toHaveBeenCalled();
  });

  it('hands over a link opened without a target, since that is a new window too', () => {
    goNative();
    installExternalLinkOpener();

    window.open('https://example.test/');

    expect(invoke).toHaveBeenCalledWith('open_external', { url: 'https://example.test/' });
  });

  it('leaves the browser alone, where window.open already works', () => {
    installExternalLinkOpener();

    window.open('https://example.test/', '_blank');

    expect(invoke).not.toHaveBeenCalled();
    expect(nativeOpen).toHaveBeenCalledWith('https://example.test/', '_blank');
  });

  // openSameWindow sert à suivre un lien interne au document : il doit rester
  // dans la fenêtre de l'app, pas partir dans le navigateur.
  it('keeps a same-window navigation inside the app', () => {
    goNative();
    installExternalLinkOpener();

    window.open('https://example.test/#bloc', '_self');

    expect(invoke).not.toHaveBeenCalled();
    expect(nativeOpen).toHaveBeenCalled();
  });

  it('never hands a script-bearing href to the system', () => {
    goNative();
    installExternalLinkOpener();

    window.open('javascript:alert(1)', '_blank');

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('externalDestination', () => {
  it('accepts the schemes a browser would hand to the system', () => {
    expect(externalDestination('https://example.test/a', '_blank')).toBe('https://example.test/a');
    expect(externalDestination('http://example.test/a', '_blank')).toBe('http://example.test/a');
    expect(externalDestination('mailto:a@example.test', '_blank')).toBe('mailto:a@example.test');
  });

  it('refuses everything that is not a destination', () => {
    expect(externalDestination('javascript:alert(1)', '_blank')).toBeUndefined();
    expect(externalDestination('data:text/html,<script>', '_blank')).toBeUndefined();
    expect(externalDestination('', '_blank')).toBeUndefined();
    expect(externalDestination(undefined, '_blank')).toBeUndefined();
  });

  it('resolves a relative href against the page, as window.open does', () => {
    expect(externalDestination('/pages/42', '_blank')).toBe(`${window.location.origin}/pages/42`);
  });
});
