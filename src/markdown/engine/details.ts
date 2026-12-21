import type { Details, PhrasingContent, RootContent } from '../../../types/data-formats/markdown-tree';

// Only structural lines are recognized. A fenced example stays a code leaf,
// and attributes outside this grammar stay visible with the usual HTML warning.
const opening = /^<details>$/i;
const closing = /^<\/details>$/i;
const summaryLine = /^(<details>\s*)?<summary>(.*?)<\/summary>(?:(.*)<\/details>)?$/i;

export const isDetailsMarker = (line: string): boolean =>
  opening.test(line) || closing.test(line) || summaryLine.test(line);

type ParseTitle = (source: string) => PhrasingContent[];

/** Pair tags among siblings after ordinary Markdown has resolved lists, quotes and fences. */
export function groupDetails(nodes: RootContent[], parseTitle: ParseTitle, limit: number): RootContent[] {
  const output: RootContent[] = [];
  const stack: Details[] = [];
  const cursor = { next: 0 };
  while (cursor.next < nodes.length) {
    const node = nodes[cursor.next++];
    const into = stack.at(-1)?.children ?? output;
    if (node.type === 'blockquote' || node.type === 'footnoteDefinition' || node.type === 'listItem') {
      node.children = groupDetails(node.children, parseTitle, limit - stack.length - 1);
    } else if (node.type === 'list') {
      node.children = node.children.map(item => ({
        ...item,
        children: groupDetails(item.children, parseTitle, limit - stack.length - 1),
      }));
    }
    if (node.type !== 'html') {
      into.push(node);
      continue;
    }
    if (closing.test(node.value) && stack.length > 0) {
      stack.pop();
      continue;
    }
    const separate = opening.test(node.value);
    const title = separate ? nodes[cursor.next] : node;
    const match = title?.type === 'html' && summaryLine.exec(title.value);
    if (!match || (separate ? match[1] !== undefined : match[1] === undefined)) {
      into.push(node);
      continue;
    }
    if (stack.length >= limit) return nodes;
    if (separate) cursor.next++;
    const details: Details = { type: 'details', children: [{ type: 'paragraph', children: parseTitle(match[2]) }] };
    into.push(details);
    if (match[3] === undefined) {
      stack.push(details);
    } else if (match[3].trim() !== '') {
      details.children.push({ type: 'paragraph', children: parseTitle(match[3].trim()) });
    }
  }
  // An unterminated wrapper must not adopt the rest of the document.
  return stack.length === 0 ? output : nodes;
}
