import { textOffsetOf } from '../../utils/caret/selection';
import type { BlokModules } from '../../../types-internal/blok-modules';

/** Where the user is: the text for the model and the blocks it names. */
export interface UserPlace {
  text: string;
  blockIds: string[];
  kind?: 'blocks' | 'text' | 'caret';
  ranges?: { blockId: string; inputIndex: number; start: number; end: number; expectText: string }[];
}

export const NOWHERE: UserPlace = { text: '', blockIds: [] };

/**
 * Where the user is, for the first message. The document view never carries
 * the selection, so it travels as text. Sync, so it reads the selection before focus leaves.
 * @param blok - the editor's modules
 */
export const describeUserPlace = (blok: BlokModules): UserPlace => {
  const selectedBlocks = blok.BlockSelection.selectedBlocks;

  // A block selection leaves no native range, or a stray one.
  if (selectedBlocks.length > 0) {
    const ids = selectedBlocks.map((block) => block.id);

    return {
      text: `(Editor context: the user selected whole blocks ${ids.join(', ')}. "This" in the request means those blocks.)`,
      kind: 'blocks',
      blockIds: ids,
    };
  }

  const ranges: NonNullable<UserPlace['ranges']> = [];
  const quotes = new Map<string, string[]>();

  // An empty share is a triple-click's end at the start of the next block.
  for (const { block, input, range } of blok.CrossBlockSelection.textSelection?.subRanges ?? []) {
    const text = range.toString();
    if (!text) continue;
    quotes.set(block.id, [...quotes.get(block.id) ?? [], text]);
    ranges.push({ blockId: block.id, inputIndex: block.inputs.indexOf(input),
      start: textOffsetOf(input, range.startContainer, range.startOffset),
      end: textOffsetOf(input, range.endContainer, range.endOffset), expectText: text });
  }

  if (quotes.size > 1) {
    const ids = [...quotes.keys()];
    const quoted = [...quotes].map(([id, parts]) => `In block ${id}: ${JSON.stringify(parts.join('\n'))}.`).join(' ');

    return {
      text: `(Editor context: the user selected text across blocks ${ids.join(', ')}. ${quoted} "This" in the request means that text.)`,
      kind: 'text',
      ranges,
      blockIds: ids,
    };
  }

  const selection = document.getSelection();
  const anchor = selection?.anchorNode ?? null;

  if (selection === null || anchor === null || !blok.UI.nodes.wrapper.contains(anchor)) {
    return NOWHERE;
  }

  const block = blok.BlockManager.getBlockByChildNode(anchor);

  if (block === undefined) {
    return NOWHERE;
  }

  const selected = selection.isCollapsed ? '' : selection.toString();
  const range = selected && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  const input = range && block.inputs.find(field => field.contains(range.startContainer) && field.contains(range.endContainer));
  const target = input && range ? {
    start: textOffsetOf(input, range.startContainer, range.startOffset),
    end: textOffsetOf(input, range.endContainer, range.endOffset),
    expectText: selected,
  } : null;
  const text = selected === ''
    ? `(Editor context: the user's caret is in block ${block.id}.) Write new content right after this block unless the request names another place.`
    : `(Editor context: the user selected this text in block ${block.id}: ${JSON.stringify(selected)}. "This" in the request means that text.)`;

  return {
    text: target ? text + ' Selected range: ' + JSON.stringify(target) : text,
    blockIds: [block.id],
    kind: selected ? 'text' : 'caret',
    ...(target && input && { ranges: [{ blockId: block.id, inputIndex: block.inputs.indexOf(input), ...target }] }),
  };
};
