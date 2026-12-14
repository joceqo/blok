// Inline marks are unconverted Markdown wherever they appear: no block type gives "**bold**" a
// meaning of its own.
const INLINE = /\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\([^)\n]+\)|`[^`\n]+`/m;
// Hashes and bullets are never legitimate text, whatever block holds them: a header reading
// "## literal" is a conversion that did not happen.
const BLOCK_MARKUP = /^#{1,6}\s|^\s*[-*+]\s+\S/m;
// Numbering is the exception. In a paragraph "1. premier point" is an ordered list that stayed
// text; in a block that already chose its structure it is just a number — and warning there cried
// wolf on every numbered heading of a generated page.
const NUMBERING = /^\s*\d+\.\s+\S/m;

export const looksLikeMarkdown = (text: string, blockType = 'paragraph'): boolean =>
  INLINE.test(text) || BLOCK_MARKUP.test(text) || (blockType === 'paragraph' && NUMBERING.test(text));
