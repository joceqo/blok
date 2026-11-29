import type { ThemeTokenValue } from '../../types/api/tokens';

/**
 * A theme, as data.
 *
 * Nothing here is executed: it is a map of custom-property names to values,
 * handed to `editor.tokens.set()` for the editor half and written with
 * `style.setProperty` for the shell half.
 *
 * The two halves exist because they are two namespaces. The editor is painted
 * by 1500-odd `--blok-*` tokens; the shell around it by ten `--desktop-*`
 * ones, which `tokens.set()` refuses by design. A theme that repainted only
 * the editor would stop at its edge and look worse than no theme at all.
 */
export interface ThemePack {
  name: string;
  /** `--blok-*` overrides. Handed to `editor.tokens.set()` untouched. */
  editor: Record<string, ThemeTokenValue>;
  /** `--desktop-*` overrides for the shell. */
  shell: Record<string, ThemeTokenValue>;
}

const KEY = 'blok:desktop:theme-pack';
const SHELL_TOKEN = /^--desktop-[a-z][a-z0-9-]*$/;
/** A value may not fetch anything, or a "data-only" theme could phone home. */
const FETCHES = /\b(?:url|image-set|image|element|-webkit-image-set)\s*\(/i;

const usable = (value: unknown): value is string =>
  typeof value === 'string' && !/[;{}]|\/\*|\*\//.test(value) && !FETCHES.test(value);

const half = (value: ThemeTokenValue, mode: 'light' | 'dark'): string | undefined => {
  const picked = typeof value === 'string' ? value : value?.[mode];

  return usable(picked) ? picked : undefined;
};

/** Which shell tokens a pack has written, so clearing one puts it back. */
let written: string[] = [];

/**
 * Paints the shell half of a pack onto `root`, for the mode now resolved.
 *
 * Passing `undefined` removes what a previous pack wrote — the shell falls
 * back to its own stylesheet rather than keeping a stale palette.
 * @param root - the element the shell reads its tokens from
 * @param pack - the theme to paint, or undefined to clear
 * @param mode - the resolved mode, not the chosen one ('auto' is resolved first)
 */
export function applyThemePack(root: HTMLElement, pack: ThemePack | undefined, mode: 'light' | 'dark'): void {
  for (const name of written) root.style.removeProperty(name);
  written = [];
  if (!pack) return;

  for (const [name, value] of Object.entries(pack.shell ?? {})) {
    // The shell's own namespace only: a pack must not reach into --blok-*
    // through this door, which has none of tokens.set()'s validation.
    if (!SHELL_TOKEN.test(name)) continue;
    const picked = half(value, mode);

    if (picked === undefined) continue;
    root.style.setProperty(name, picked);
    written.push(name);
  }
}

export function readThemePack(): ThemePack | undefined {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');

    if (!saved || typeof saved !== 'object' || typeof (saved as ThemePack).name !== 'string') return;

    const pack = saved as ThemePack;

    return { name: pack.name, editor: pack.editor ?? {}, shell: pack.shell ?? {} };
  } catch { return; }
}

export function saveThemePack(pack: ThemePack | undefined): void {
  if (!pack) { localStorage.removeItem(KEY); return; }
  try { localStorage.setItem(KEY, JSON.stringify(pack)); } catch { /* a full store keeps the old theme */ }
}
