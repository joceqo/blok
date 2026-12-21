import type { BlockToolDescription } from '../../../types/tools/tool-description';

export const CODE_DATA = {
  type: 'object',
  description: 'A code block. `code` is raw text, never HTML.',
  required: ['code', 'language'],
  additionalProperties: false,
  properties: {
    code: { type: 'string' },
    language: { type: 'string', description: 'Language identifier, e.g. "javascript", "plain text".' },
    lineNumbers: { type: 'boolean' },
    wrapLines: { type: 'boolean' },
    showFilename: { type: 'boolean' },
    diagramTheme: { enum: ['default', 'neutral', 'forest', 'dark'], description: 'The Mermaid theme a `mermaid` diagram is drawn with. Omit it to follow the page\'s own theme.' },
    filename: { type: 'string', description: 'File name shown above the code, e.g. "block.ts". Omitted when empty.' },
  },
};

export const describeCode = (_config: Record<string, unknown> = {}): BlockToolDescription => ({
  summary: 'A code block with a language and an optional file name.',
  guidance: '`code` is raw text, never HTML and never a Markdown fence. Use "mind-elixir" with a Mermaid mindmap or a Mind Elixir JSON tree. To link a node to a Blok page, add "%% page: PAGE_ID" after that node in Mermaid, or add a "pageId" field to its JSON. Give a Mermaid node a stable ID with "%% id: NODE_ID" after the node. To show a synchronized subtree, start a mindmap with the comment "%% source: PAGE_ID/BLOCK_ID/NODE_ID". Edit the source block to update its linked subtrees.',
  data: CODE_DATA,
  inputFields: [],
  defaultData: { code: '', language: 'plain text' },
  fillMissing: ['language'],
  examples: [{ code: 'const a = 1;', language: 'javascript', filename: 'a.js' }],
  summaryFields: ['language', 'filename'],
  findFields: ['code'],
});
