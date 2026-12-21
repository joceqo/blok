import type { AgentContract } from '../../../types/tool-manifest';
import { PAGE_CREATE_RULE, pagesInsert, SHARED_RULES } from '../../agent/guidance';

/** Rules only an MCP agent gets: it opens sub-pages itself. */
export const MCP_RULES: readonly string[] = [
  '- To edit a known page, use blok_open with write: true and view: "edit". Use the returned block ids and revision in a single blok_execute with expectRevision. Read further when a needed block or text is missing or truncated. Check the receipt for changes and warnings.',
  '- A page block\'s data.pageId is the id of its sub-page document; open it with blok_open to write inside it.',
  '- For an index requested as a Table view with pages (for example, "vue Table avec des sous-pages" or "table de pages"), use database.create with view: "table". If the database already exists and needs a Table view, use database.addView with type: "table". Each row opens its guide. Use database.addRows with body for new guides and reuse existing guides. Use table.create for a static grid.',
  '- Give each new index guide a recognizable emoji icon and use the same icon on its row. Preserve existing icons unless the user asks to change them.',
  '- After creating an index, check the active view, row-to-guide links and icons in the blok_execute receipt. Use a targeted blok_read for anything the receipt does not confirm. A full reread is optional.',
];

/** The same rules the in-app assistant gets, minus the in-app-only ones. */
export const mcpInstructions = (contract: AgentContract): string => [
  'How to write rich text in Blok:',
  contract.guidance.general.trim(),
  '',
  'Rules for editing a Blok document:',
  ...SHARED_RULES,
  ...(pagesInsert(contract) ? [PAGE_CREATE_RULE] : []),
  ...MCP_RULES,
].join('\n');
