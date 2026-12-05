import { isDeepStrictEqual } from 'node:util';
import { Doc, XmlText, encodeStateVector, encodeStateAsUpdate } from 'yjs';
import { DocumentStore } from '../../../../../../src/components/modules/yjs/document-store.ts';
import { YBlockSerializer } from '../../../../../../src/components/modules/yjs/serializer.ts';
import { readPageFields } from '../../../../../../src/components/modules/yjs/page-fields.ts';
import { isElementNode, NS, parseFragment, serialize } from '../../../../../../src/html/index.ts';
import { CURRENT_RICH_TEXT_FIELDS } from '../../../../../../src/shared/rich-text/fields.ts';
import { segmentsToHtml } from '../../../../../../src/shared/rich-text/segments-to-html.ts';
import { htmlToSegmentsNode } from '../../../../../../src/view/rich-text-node.ts';

export type Snapshot = Record<string, unknown> | null;
const core = new Set(['blocks', 'title', 'icon', 'cover']);
export function envelope(data: Snapshot): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => !core.has(key)));
}
// The editor renders a formatted text as HTML, because its tools read HTML.
// A page projection answers the segments themselves, as the Go and C# hosts do.
class ProjectionSerializer extends YBlockSerializer {
  public override yValueToPlain(value: unknown, depth = 0): unknown {
    const plain = super.yValueToPlain(value, depth);
    // Past the depth cap the base reader answers null, and that still stands.
    return value instanceof XmlText && typeof plain === 'string' ? this.readRichText(value) : plain;
  }
}
const richText = new ProjectionSerializer({ htmlToSegments: htmlToSegmentsNode });
function store() {
  return new DocumentStore(new ProjectionSerializer({ htmlToSegments: htmlToSegmentsNode }));
}
function requireJson(value: unknown, path = '$', allowUndefined = false): void {
  if (allowUndefined && value === undefined) return;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value))
  )
    return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => requireJson(item, `${path}[${index}]`, allowUndefined));
    return;
  }
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    Object.entries(value).forEach(([key, item]) => requireJson(item, `${path}.${key}`, allowUndefined));
    return;
  }
  const kind = value === undefined ? 'undefined'
    : typeof value === 'number' ? `number(${String(value)})`
    : `${typeof value}/${Object.prototype.toString.call(value)}/${(value as object)?.constructor?.name ?? '?'}`;
  throw new Error(`Unrepresentable page value at ${path}: ${kind}`);
}
function output(s: DocumentStore, extra: Record<string, unknown>): Record<string, unknown> {
  const pageFields = readPageFields(s.page);
  requireJson({ ...extra, ...pageFields });
  const blocks = s.toJSON();
  for (const [index, { data, ...fields }] of blocks.entries()) {
    const path = `$.blocks[${index}]`;
    requireJson(fields, path);
    // Go projects undefined block-data members by omitting the key, and array slots as null.
    // JSON.stringify below applies both rules without changing the Yjs document.
    requireJson(data, path + '.data', true);
  }
  return JSON.parse(JSON.stringify({ ...extra, blocks, ...pageFields }));
}
const blockKeys = new Set([
  'id',
  'type',
  'data',
  'tunes',
  'parentId',
  'contentIds',
  'createdAt',
  'createdBy',
  'createdWith',
  'lastEditedAt',
  'lastEditedBy',
  'lastEditedWith',
]);

const inlineAliases = new Map([['b', 'strong'], ['em', 'i'], ['del', 's'], ['strike', 's']]);

function canonicalMarkAliases(html: string): string {
  if (!/<(?:b|em|del|strike)>/.test(html)) return html;
  const fragment = parseFragment(html);
  // The HTML parser can repair broken markup and discard duplicate attributes.
  // Only rename elements when parsing itself preserves every byte of the input.
  if (serialize(fragment) !== html) return html;
  const pending = [...fragment.childNodes];
  while (pending.length) {
    const node = pending.pop()!;
    if (!isElementNode(node) || node.namespaceURI !== NS.HTML) continue;
    const canonical = inlineAliases.get(node.tagName);
    if (canonical && !node.attrs.length) node.nodeName = node.tagName = canonical;
    for (const child of node.childNodes) pending.push(child);
  }
  return serialize(fragment);
}

/**
 * A rich field a legacy source still holds as HTML, in the shape the
 * projection answers it. Segments only when rendering them back yields the
 * same markup, so a field the format-2 schema would normalize away stays the
 * string it was and fails the comparison it is handed to.
 */
function asProjected(html: string): unknown {
  const segments = richText.toRichSegments(html);
  return segments !== null && segmentsToHtml(segments) === canonicalMarkAliases(html) ? segments : html;
}

/** A legacy HTML mark may have a different spelling in the Yjs projection. */
export function matchesProjection(projected: Snapshot, source: Snapshot): boolean {
  if (isDeepStrictEqual(projected, source)) return true;
  if (!projected || !source || !Array.isArray(source.blocks)) return false;
  requireJson(source);
  const blocks = source.blocks.map(block => {
    if (!block || typeof block.type !== 'string' || !Object.hasOwn(CURRENT_RICH_TEXT_FIELDS, block.type) ||
        !block.data || typeof block.data !== 'object' || Array.isArray(block.data)) return block;
    const data = { ...block.data };
    for (const field of CURRENT_RICH_TEXT_FIELDS[block.type]!) {
      if (typeof data[field] === 'string') data[field] = asProjected(data[field]);
    }
    return { ...block, data };
  });
  return isDeepStrictEqual(projected, { ...source, blocks });
}

/**
 * Refuse a block whose `data` the serializer would read with `Object.entries`,
 * which throws a TypeError a room can only report as a 503. Go refuses the
 * same two shapes with one message, absent and null alike.
 */
function requireBlockData(blocks: readonly unknown[]): void {
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const { id, data } = block as { id?: unknown; data?: unknown };
    if (data === undefined || data === null)
      throw new Error(`Page block "${typeof id === 'string' ? id : ''}" data is null`);
  }
}

// Use the editor's format-2 serializer in both directions. Refuse to seed
// data which it would silently normalize away, including missing block IDs.
export function seedUpdate(data: Snapshot): Uint8Array {
  const s = store();
  try {
    if (data !== null) {
      if (!Array.isArray(data.blocks)) throw new Error('Page must contain a blocks array');
      requireBlockData(data.blocks);
      s.fromJSON(data.blocks);
      s.pageFromJSON(data);
      if (!matchesProjection(output(s, envelope(data)), data))
        throw new Error('Page cannot round-trip through the format-2 schema without loss');
    }
    return s.encodeStateAsUpdate();
  } finally {
    s.destroy();
  }
}

export function exportPage(doc: Doc, extra: Record<string, unknown>): Record<string, unknown> {
  for (const key of doc.share.keys()) {
    if (!['blocks', 'root', 'page', 'values'].includes(key))
      throw new Error('Unprojectable Yjs root: ' + key);
  }
  const s = store();
  try {
    s.applyRemoteUpdate(encodeStateAsUpdate(doc));
    for (const key of s.page.keys())
      if (!['title', 'icon', 'cover'].includes(key)) throw new Error('Unprojectable page field: ' + key);
    for (const [id, block] of s.blocksMap) {
      if (!block || typeof block.keys !== 'function' || block.get('id') !== id)
        throw new Error('Unprojectable block ID');
      for (const key of block.keys())
        if (!blockKeys.has(key)) throw new Error('Unprojectable block field: ' + key);
    }
    // history.track() stores host values in the journal's Yjs map. The page JSON only projects editor content.
    const result = output(s, extra);
    if (!Array.isArray(result.blocks) || result.blocks.length !== s.blocksMap.size)
      throw new Error('Unprojectable block structure');
    const visiblePageFields = readPageFields(s.page);
    if (!isDeepStrictEqual(s.page.toJSON(), JSON.parse(JSON.stringify(visiblePageFields))))
      throw new Error('Unprojectable page metadata');
    return result;
  } finally {
    s.destroy();
  }
}

/** Derive a CRDT operation on the current document, retaining the IDs of blocks that survive. */
export function restorePage(doc: Doc, data: Record<string,unknown>): Uint8Array {
  const s = store();
  try {
    if (!Array.isArray(data.blocks)) throw new Error('Invalid historical blocks');
    requireBlockData(data.blocks);
    s.applyRemoteUpdate(encodeStateAsUpdate(doc));
    s.fromJSON(data.blocks);
    s.pageFromJSON(data);
    if (!matchesProjection(output(s,envelope(data)),data)) throw new Error('Restore changed the target projection');
    return s.encodeStateAsUpdate(encodeStateVector(doc));
  } finally { s.destroy(); }
}
