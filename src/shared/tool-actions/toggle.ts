import type { ToolActionImpl } from '../../../types/tools/tool-description';

interface WrapArgs {
  from: string[];
  title: string;
  parentId?: string | null;
  position?: unknown;
}

const wrap: ToolActionImpl<WrapArgs, undefined, { id: string; childIds: string[] }> = {
  run: (ctx, args) => {
    const selected = new Set(args.from);

    if (selected.size === 0 || selected.size !== args.from.length || args.title.trim() === '') {
      return ctx.fail('INVALID_ARGS', 'Pass a title and one or more distinct block ids.');
    }
    const first = ctx.read(args.from[0]) ?? ctx.fail('PRECONDITION_FAILED', 'A selected block no longer exists.');
    const childIds = ctx.childrenOf(first.parentId).filter(id => selected.has(id));

    if (childIds.length !== selected.size) {
      return ctx.fail('PRECONDITION_FAILED', 'All selected blocks must exist and have the same parent.');
    }
    if ((args.parentId !== undefined && args.parentId !== first.parentId) || args.position !== undefined) {
      return ctx.fail('INVALID_ARGS', 'The toggle takes the place of the first selected sibling. Omit parentId and position.');
    }
    const id = ctx.insert({
      type: ctx.tool, parentId: first.parentId, position: { before: childIds[0] },
      data: { text: [{ text: args.title }] }, children: [], checked: true,
    });

    childIds.forEach(child => ctx.move(child, { parentId: id, position: 'end' }));

    return { id, childIds };
  },
};

export const TOGGLE_ACTION_HANDLERS: Readonly<Record<string, ToolActionImpl>> = { wrap };
