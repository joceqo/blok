/**
 * The one place that decides whether an extension may run.
 *
 * Two kinds, and they are not the same risk. A `data` extension is a
 * declaration — a theme's token map, an order, a label — and nothing in it is
 * executed, so it runs anywhere. A `code` extension is a module the host
 * imports, and it runs with the reader's session: on the desktop that means
 * their disk and their embedded database.
 *
 * Today only the desktop admits code. The web is not closed on principle, it
 * is closed until a shared space can answer "who installed this, pinned to
 * which revision, and did THIS reader agree" — the server already pins the
 * revision and restricts installing to an admin; per-reader consent is what
 * is still missing.
 *
 * It exists as one function from the first day on purpose. The day the web
 * opens, this file changes and nothing else does — otherwise the decision
 * would have to be found again at every call site.
 */
export type ExtensionKind = 'data' | 'code';

export interface ExtensionHost {
  /** True when the host is the desktop app rather than a browser tab. */
  native: boolean;
}

/** Reads the host Blok is running in. */
export function extensionHost(): ExtensionHost {
  return { native: typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window };
}

/**
 * Whether an extension of this kind may run in this host.
 * @param kind - what the extension is: a declaration, or code to import
 * @param host - where Blok is running
 */
export function mayRun(kind: ExtensionKind, host: ExtensionHost = extensionHost()): boolean {
  return kind === 'data' || host.native;
}
