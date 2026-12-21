import type { MindElixirData, NodeObj } from 'mind-elixir';

const LEFT = 0;
const RIGHT = 1;
const BOTH = 2;
const NODE_SHAPE = /^(?:[\w-]+)?(?:\(\((.*)\)\)|\{\{(.*)\}\}|\)\)(.*)\(\(|\[(.*)\]|\((.*)\)|>(.*)\])$/;
const PAGE_ID = /^[\w-]{1,128}$/;

interface MindMapMetadata {
  pageId: string;
}

export type MindMapSource = MindElixirData<MindMapMetadata>;
export type MindMapNode = NodeObj<MindMapMetadata>;

export interface MindMapReference {
  pageId: string;
  blockId: string;
  nodeId: string;
}

/** A Mermaid comment keeps the reference readable in the Code tab. */
export function mindMapReference(code: string): MindMapReference | undefined {
  const match = /^\s*%%[ \t]*source:[ \t]*([\w-]{1,128})\/([\w-]{1,128})\/([\w-]{1,128})[ \t]*$/m.exec(code);

  if (match) return { pageId: match[1], blockId: match[2], nodeId: match[3] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Import the hierarchy rather than passing untrusted JSON to the renderer.
 * The only navigation field in a snippet is a Blok page ID.
 */
function fromJson(input: string): MindMapSource {
  const parsed: unknown = JSON.parse(input);
  const root = isRecord(parsed) && 'nodeData' in parsed ? parsed.nodeData : parsed;
  const ids = new Set<string>();

  function read(value: unknown, path: string): MindMapNode {
    if (!isRecord(value) || typeof value.topic !== 'string' || value.topic.trim() === '') {
      throw new Error('Expected a node with a topic');
    }

    const id = typeof value.id === 'string' ? value.id : path;

    if (!/^[\w-]+$/.test(id) || ids.has(id)) {
      throw new Error('Expected a unique node ID containing letters, digits, underscores or hyphens');
    }

    ids.add(id);

    return {
      id,
      topic: value.topic,
      ...(value.direction === LEFT || value.direction === RIGHT ? { direction: value.direction } : {}),
      ...(typeof value.pageId === 'string' && PAGE_ID.test(value.pageId) ? { metadata: { pageId: value.pageId } } : {}),
      ...(Array.isArray(value.children) ? { children: value.children.map((child, index) => read(child, `${path}-${index + 1}`)) } : {}),
    };
  }

  return { nodeData: read(root, 'root'), direction: BOTH };
}

/** Read the indented nodes used by Mermaid mindmaps, including Atlas left/right classes. */
function fromMindmap(lines: string[]): MindMapSource {
  const stack: { indent: number; node: MindMapNode }[] = [];
  const ids = new Set<string>();
  let root: MindMapNode | undefined;

  for (const line of lines) {
    const body = line.trim();

    if (body.startsWith('%%')) {
      const current = stack.at(-1)?.node;
      const pageId = /^%%\s*page:\s*([\w-]{1,128})$/.exec(body)?.[1];
      const id = /^%%\s*id:\s*([\w-]{1,128})$/.exec(body)?.[1];

      if (current && pageId) current.metadata = { pageId };
      if (current && id && id !== current.id) {
        if (ids.has(id)) throw new Error('Expected a unique node ID');

        ids.delete(current.id);
        current.id = id;
        ids.add(id);
      }
      continue;
    }

    if (body === '' || body.startsWith('::icon(')) continue;

    const [label, classes = ''] = body.split(/:::(?=[\w ]+\s*$)/, 2);
    const modifiers = classes.split(/\s+/);
    const direction = modifiers.includes('left') ? LEFT : modifiers.includes('right') ? RIGHT : undefined;

    if (label === '' && body.startsWith(':::')) {
      const current = stack.at(-1)?.node;

      if (current && direction !== undefined) current.direction = direction;
      continue;
    }

    const raw = label.trim();
    const shape = NODE_SHAPE.exec(raw);
    const topic = (shape?.slice(1).find((capture) => capture !== undefined) ?? raw)
      .trim().replace(/^"(.*)"$/, '$1').replaceAll('#quot;', '"').replaceAll('#35;', '#');
    const indent = line.match(/^[ \t]*/)?.[0].replaceAll('\t', '  ').length ?? 0;

    while (stack.length > 0 && stack.at(-1)!.indent >= indent) stack.pop();

    const parent = stack.at(-1)?.node;

    if (topic === '' || (root && !parent)) throw new Error('Expected one indented mindmap root');

    const children = parent ? (parent.children ??= []) : null;
    const id = parent && children ? `${parent.id}-${children.length + 1}` : 'root';
    if (ids.has(id)) throw new Error('Expected a unique node ID');
    ids.add(id);
    const node: MindMapNode = { id, topic, ...(direction !== undefined ? { direction } : {}) };

    if (children) children.push(node);
    else root = node;
    stack.push({ indent, node });
  }

  if (!root) throw new Error('Expected a mindmap root');

  return { nodeData: root, direction: BOTH };
}

export function parseMindElixirSource(code: string): MindMapSource {
  const input = code.trim();
  const lines = input.split(/\r?\n/);

  if (lines[0] === 'mindmap') return fromMindmap(lines.slice(1));

  return fromJson(input);
}

export function mindMapPath(node: MindMapNode, id: string): MindMapNode[] | undefined {
  if (node.id === id) return [node];

  for (const child of node.children ?? []) {
    const path = mindMapPath(child, id);

    if (path) return [node, ...path];
  }
}

/** The linked branch becomes the root, with the original branches and links below it. */
export function projectMindMap(source: MindMapSource, nodeId: string): MindMapSource | undefined {
  const node = mindMapPath(source.nodeData, nodeId)?.at(-1);
  if (node) return { direction: BOTH, nodeData: { ...node, metadata: undefined } };
}

const normalizeQuery = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();

export function searchMindMap(node: MindMapNode, query: string): { id: string; topic: string; parents: string[] }[] {
  const needle = normalizeQuery(query);
  const matches: { id: string; topic: string; parents: string[] }[] = [];

  if (!needle) return matches;

  function walk(current: MindMapNode, parents: string[]): void {
    if (normalizeQuery(current.topic).includes(needle)) matches.push({ id: current.id, topic: current.topic, parents });
    for (const child of current.children ?? []) walk(child, [...parents, current.topic]);
  }

  walk(node, []);

  return matches;
}

/** Number of levels below the root, including the leaves of the deepest branch. */
export function mindMapDepth(node: MindMapNode): number {
  return (node.children ?? []).reduce((max, child) => Math.max(max, 1 + mindMapDepth(child)), 0);
}

/** Build a fresh tree: Mind Elixir attaches runtime state and parents to its input. */
export function mindMapAtDepth(
  { nodeData, direction }: MindMapSource,
  depth: number,
  pageHref?: (pageId: string) => string | undefined
): MindMapSource {
  function apply(node: MindMapNode, level: number): MindMapNode {
    const pageId = node.metadata?.pageId;
    const hyperLink = pageId ? pageHref?.(pageId) : undefined;

    return {
      ...node,
      expanded: level < depth,
      ...(hyperLink && { hyperLink }),
      children: node.children?.map((child) => apply(child, level + 1)),
    };
  }

  return { direction, nodeData: apply(nodeData, 0) };
}
