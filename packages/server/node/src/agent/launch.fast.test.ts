import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveAgentBinary } from './launch.ts';

let root: string;
const executable = (dir: string, name: string) => {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, '#!/bin/sh\n');
  chmodSync(path, 0o755);
  return path;
};

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'blok-agent-path-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('takes the binary it is told to take, whatever PATH says', () => {
  const chosen = executable(join(root, 'chosen'), 'codex');
  executable(join(root, 'bin'), 'codex');

  const found = resolveAgentBinary('codex', { PATH: join(root, 'bin'), BLOK_AGENT_CODEX_COMMAND: chosen });

  expect(found).toBe(chosen);
});

/**
 * A shim that REPLACES the CLI rather than locating it. cmux's wrapper
 * swallowed the prompt written to stdin: the model was reached with zero input
 * tokens, and all the editor could say was "Réponse vide".
 */
it('walks past a directory of shims that stand in for the CLI', () => {
  const shim = join(root, '.cmuxterm', 'cmux-cli-shims', 'abc');
  executable(shim, 'codex');
  const real = executable(join(root, 'bin'), 'codex');

  const found = resolveAgentBinary('codex', { PATH: [shim, join(root, 'bin')].join(delimiter) });

  expect(found).toBe(real);
});

it('says where to get the CLI when there is none, and how to name it', () => {
  expect(() => resolveAgentBinary('codex', { PATH: join(root, 'empty') }))
    .toThrow(/BLOK_AGENT_CODEX_COMMAND/);
});

it('refuses an override that points at nothing, rather than falling back in silence', () => {
  executable(join(root, 'bin'), 'codex');

  expect(() => resolveAgentBinary('codex', {
    PATH: join(root, 'bin'), BLOK_AGENT_CODEX_COMMAND: join(root, 'absent'),
  })).toThrow(/absent/);
});
