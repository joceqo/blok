import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const supervisor = readFileSync(resolve('desktop/runtime/supervisor.ts'), 'utf8');

/**
 * `start()` takes `failed = stop` — any service that dies tears down every
 * other one. That is right for PostgreSQL and wrong for the agent: a missing
 * CLI once took the whole stack with it, PostgreSQL receiving a fast shutdown
 * six milliseconds after the agent's stack trace, and the workspace would not
 * open at all. A service whose absence only removes a feature must pass its
 * own handler.
 */
const OPTIONAL = ['Agent'];

describe('a service the workspace can open without', () => {
  it.each(OPTIONAL)('%s does not take the stack down with it', (label) => {
    const call = supervisor.slice(supervisor.indexOf(`start('${label}'`));
    expect(call, `start('${label}' …) is not in supervisor.ts`).not.toBe('');
    const args = call.slice(0, call.indexOf('\n  start(', 1) + 1 || call.indexOf(');') + 2);
    // The fifth argument is the failure handler; without it the default is `stop`.
    expect(args, `${label} still uses the default failure handler, which stops every service`)
      .toMatch(/\}\s*,\s*\(error\)\s*=>/);
  });

  it('still lets the document store stop everything, because nothing survives it', () => {
    const call = supervisor.slice(supervisor.indexOf("start('PostgreSQL'"));
    const args = call.slice(0, call.indexOf(');') + 2);
    expect(args).not.toMatch(/\(error\)\s*=>/);
  });
});
