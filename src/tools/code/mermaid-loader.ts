import type mermaidType from 'mermaid';

const state = {
  mermaidPromise: null as Promise<typeof mermaidType> | null,
  theme: null as string | null,
};

/**
 * Mermaid keeps ONE global config, so the theme is re-applied on every render
 * rather than once at load: two diagrams on a page may ask for different ones.
 * @param theme - the Mermaid theme the next render draws with
 */
async function loadMermaid(theme: string): Promise<typeof mermaidType> {
  if (!state.mermaidPromise) {
    state.mermaidPromise = import('mermaid').then((mod) => mod.default);
  }

  const mermaid = await state.mermaidPromise;

  if (state.theme !== theme) {
    state.theme = theme;
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme as Parameters<typeof mermaid.initialize>[0]['theme'] });
  }

  return mermaid;
}

/**
 * Render a Mermaid diagram string to SVG. Lazy-loads Mermaid on first call.
 * @param code - the diagram source
 * @param theme - the Mermaid theme to draw it with
 */
export async function renderMermaid(code: string, theme = 'default'): Promise<string> {
  try {
    const mermaid = await loadMermaid(theme);

    const parseResult = await mermaid.parse(code, { suppressErrors: true });

    if (parseResult === false) {
      return '<span class="text-red-500 text-sm">Invalid Mermaid syntax</span>';
    }

    const id = `mermaid-${crypto.randomUUID()}`;
    const result = await mermaid.render(id, code);

    return result.svg;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    const escaped = message
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

    return `<span class="text-red-500 text-sm">${escaped}</span>`;
  }
}
