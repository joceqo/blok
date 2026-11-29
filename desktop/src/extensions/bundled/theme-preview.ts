import type { ExtensionContribution } from '../registry';

/**
 * An extension that ships with Blok, written against nothing but the surface
 * any extension has.
 *
 * It exists to prove the claim. If this can be produced from `SLOT` and the
 * contribution shape alone — no reaching into a module, no private import —
 * then the surface is enough for anyone else's. A built-in rewritten as an
 * extension would prove the same thing, but removing a published tool from
 * the library is a breaking change for every consumer, and that is not a
 * decision to take as a side effect.
 *
 * It reads and never writes, like bb's own Theme Preview: "it never creates,
 * writes, forks, repairs, or deletes a theme resource". The agent thread
 * writes the theme; this only says what the page resolved and whether the ink
 * holds against the surface it sits on.
 */
const ANCHORS = [
  '--blok-bg-primary',
  '--blok-text-primary',
  '--blok-text-secondary',
  '--blok-popover-bg',
  '--blok-item-hover-bg',
  '--blok-icon-active-bg',
  '--blok-border-subtle',
  '--blok-link',
  '--blok-focus-ring',
] as const;

/** The floor for body text. Guidance, never a block — bb treats it the same way. */
const READABLE = 4.5;

const channel = (part: number): number =>
  part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;

/** Parses `#rgb` and `#rrggbb` only. Anything else is "I cannot say". */
function luminance(colour: string): number | undefined {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(colour.trim())?.[1];

  if (!hex) return;
  const full = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map(at => channel(parseInt(full.slice(at, at + 2), 16) / 255));

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The WCAG ratio between ink and the surface behind it.
 *
 * Undefined rather than a number when either side is not a plain colour: a
 * guess shown as a measurement is worse than an honest gap, because the
 * reader would act on it.
 * @param ink - the text colour
 * @param surface - what it is painted on
 */
export function contrast(ink: string, surface: string): number | undefined {
  const [a, b] = [luminance(ink), luminance(surface)];

  if (a === undefined || b === undefined) return;

  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * What the page resolved for each name — not what a theme asked for.
 * @param host - the element to resolve against
 * @param names - the custom properties to read
 */
export function readTokens(host: HTMLElement, names: readonly string[]): Record<string, string> {
  const computed = getComputedStyle(host);
  const read: Record<string, string> = {};

  for (const name of names) read[name] = computed.getPropertyValue(name).trim();

  return read;
}

function openPanel(): HTMLElement {
  const panel = document.createElement('aside');

  panel.setAttribute('data-blok-theme-preview', '');
  panel.setAttribute('data-blok-interface', 'shell');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Aperçu du thème');

  const resolved = readTokens(document.documentElement, ANCHORS);
  const surface = resolved['--blok-bg-primary'] || '#ffffff';

  for (const name of ANCHORS) {
    const row = document.createElement('p');
    const value = resolved[name] || '—';
    const ratio = name.includes('text') ? contrast(value, surface) : undefined;

    row.textContent = ratio === undefined
      ? `${name}  ${value}`
      : `${name}  ${value}  ${ratio.toFixed(1)}:1${ratio < READABLE ? '  trop faible' : ''}`;
    panel.append(row);
  }

  return panel;
}

export default function themePreview(): ExtensionContribution {
  return {
    slots: {
      'shell.headerActions': [{
        id: 'theme-preview',
        render() {
          const button = document.createElement('button');

          button.type = 'button';
          button.textContent = 'Thème';
          button.setAttribute('aria-label', 'Aperçu du thème');
          button.addEventListener('click', () => {
            const open = document.querySelector('[data-blok-theme-preview]');

            if (open) { open.remove(); return; }
            document.body.append(openPanel());
          });

          return button;
        },
      }],
    },
  };
}
