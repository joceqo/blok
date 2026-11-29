import { describe, expect, it, vi } from 'vitest';

import { OPERATION } from '../../../src/components/constants/operations';
import { createHooks, HookDenied } from '../../../src/shared/extensions/hooks';

describe('intercepting an operation', () => {
  it('lets a hook watch without changing anything', async () => {
    const hooks = createHooks();
    const seen: unknown[] = [];

    hooks.on(OPERATION.experimental_blockInsert, async (input, next) => {
      seen.push(input);

      return next();
    });

    expect(await hooks.run(OPERATION.experimental_blockInsert, { tool: 'paragraph' },
      (input) => ({ made: input.tool }))).toEqual({ made: 'paragraph' });
    expect(seen).toEqual([{ tool: 'paragraph' }]);
  });

  it('lets a hook rewrite what the operation receives', async () => {
    const hooks = createHooks();

    hooks.on(OPERATION.experimental_blockInsert, async (input, next) => next({ ...input, tool: 'callout' }));

    expect(await hooks.run(OPERATION.experimental_blockInsert, { tool: 'paragraph' },
      (input) => ({ made: input.tool }))).toEqual({ made: 'callout' });
  });

  it('lets a hook refuse, and the operation never runs', async () => {
    const hooks = createHooks();
    const implementation = vi.fn();

    hooks.on(OPERATION.experimental_blockInsert, async () => { throw new HookDenied('read-only day'); });

    await expect(hooks.run(OPERATION.experimental_blockInsert, {}, implementation))
      .rejects.toThrow('read-only day');
    expect(implementation).not.toHaveBeenCalled();
  });

  it('lets a hook answer in place of the operation', async () => {
    const hooks = createHooks();
    const implementation = vi.fn();

    hooks.on(OPERATION.experimental_blockInsert, async () => ({ made: 'from the hook' }));

    expect(await hooks.run(OPERATION.experimental_blockInsert, {}, implementation))
      .toEqual({ made: 'from the hook' });
    expect(implementation).not.toHaveBeenCalled();
  });

  it('refuses rather than passing through when a hook crashes', async () => {
    const hooks = createHooks();
    const implementation = vi.fn();

    hooks.on(OPERATION.experimental_blockInsert, async () => { throw new TypeError('undefined is not a function'); });

    // Fail closed. A hook that was asked to vet an insert and then crashed has
    // vetted nothing: letting the insert through anyway is the one outcome
    // its author certainly did not intend.
    await expect(hooks.run(OPERATION.experimental_blockInsert, {}, implementation)).rejects.toThrow();
    expect(implementation).not.toHaveBeenCalled();
  });

  it('runs hooks outermost-first, each able to stop the rest', async () => {
    const hooks = createHooks();
    const order: string[] = [];

    hooks.on(OPERATION.experimental_blockInsert, async (input, next) => {
      order.push('first in');
      const result = await next();

      order.push('first out');

      return result;
    });
    hooks.on(OPERATION.experimental_blockInsert, async (input, next) => {
      order.push('second');

      return next();
    });

    await hooks.run(OPERATION.experimental_blockInsert, {}, () => { order.push('operation'); });
    expect(order).toEqual(['first in', 'second', 'operation', 'first out']);
  });

  it('runs the operation untouched when nothing is hooked', async () => {
    const hooks = createHooks();

    expect(await hooks.run(OPERATION.experimental_blockInsert, { tool: 'quote' },
      (input) => input.tool)).toBe('quote');
  });

  it('refuses an operation nobody declared', () => {
    const hooks = createHooks();

    expect(() => hooks.on('block.whatever' as never, async (i, next) => next())).toThrow(/block\.whatever/);
  });
});
