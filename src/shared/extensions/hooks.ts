import { OPERATION, type OperationName } from '../../components/constants/operations';

/**
 * Thrown by a hook that refuses an operation.
 *
 * Distinct from any other error on purpose: a refusal is a decision the hook
 * meant to make, and the caller should be able to tell it apart from a hook
 * that simply broke — even though both stop the operation.
 */
export class HookDenied extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'HookDenied';
  }
}

/**
 * What a hook receives. `next` continues the chain; calling it with an
 * argument rewrites what the operation sees. Not calling it at all answers in
 * place of the operation.
 */
export type Hook<Input = Record<string, unknown>, Output = unknown> =
  (input: Input, next: (rewritten?: Input) => Promise<Output>) => Promise<Output>;

export interface HookRegistry {
  on(operation: OperationName, hook: Hook): () => void;
  run<Input extends Record<string, unknown>, Output>(
    operation: OperationName,
    input: Input,
    implementation: (input: Input) => Output | Promise<Output>,
  ): Promise<Output>;
}

const declared = new Set<string>(Object.values(OPERATION));

export function createHooks(): HookRegistry {
  const chains = new Map<OperationName, Hook[]>();

  return {
    on(operation, hook) {
      if (!declared.has(operation)) {
        throw new Error(`Unknown operation "${operation}". Declare it in src/components/constants/operations.ts.`);
      }
      const chain = chains.get(operation) ?? [];

      chain.push(hook);
      chains.set(operation, chain);

      let removed = false;

      return () => {
        if (removed) return;
        removed = true;
        const current = chains.get(operation);
        const at = current?.indexOf(hook) ?? -1;

        if (current && at !== -1) current.splice(at, 1);
      };
    },

    async run(operation, input, implementation) {
      const chain = chains.get(operation) ?? [];

      /**
       * Walks the chain outermost-first. A hook that never calls `next` stops
       * every hook after it AND the operation — which is what answering in
       * place of it means.
       *
       * A hook that throws stops the operation too, whatever it threw. That is
       * deliberate: a hook asked to vet an insert and then crashed has vetted
       * nothing, and letting the insert through anyway is the one outcome its
       * author certainly did not intend. Fail closed.
       */
      const step = async (at: number, carried: typeof input): Promise<unknown> => {
        const hook = chain[at];

        if (!hook) return await implementation(carried);

        return await hook(carried as Record<string, unknown>,
          (rewritten) => step(at + 1, (rewritten ?? carried) as typeof carried));
      };

      return await step(0, input) as Awaited<ReturnType<typeof implementation>>;
    },
  };
}
