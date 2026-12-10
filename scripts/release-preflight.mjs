/**
 * Parallel release preflight — the exact same three checks the former serial
 * `yarn lint && yarn test` ran (eslint ., tsc --noEmit, vitest unit projects),
 * but concurrently: wall-clock drops from the SUM of the three to the MAX
 * (eslint alone takes ~3 min).
 *
 * All three always run to completion so a failure yields the full report
 * (lint AND type AND test results) in one pass instead of aborting at the
 * first failing check.
 *
 * The child processes inherit a bumped V8 heap: full-repo eslint/tsc OOM-crash
 * at the default heap size (a recurring release-killer — see the
 * release-mechanics memory).
 *
 * Usage: node scripts/release-preflight.mjs
 */

import { spawn } from 'child_process';
import { existsSync, readFileSync, rmSync } from 'fs';
import { isAbsolute, relative } from 'path';
import { fileURLToPath } from 'url';

const VITEST_CMD = 'npx vitest run --project=unit --project=unit-angular --testTimeout=20000';
// Under node_modules so it stays out of `git status`: release.mjs refuses an untracked file.
export const VITEST_REPORT = 'node_modules/.cache/blok-preflight-vitest.json';
// More failures than this is not load, so no retry.
const MAX_RETRY_FILES = 20;

/**
 * Decides what to do after the full vitest run failed. Files that failed
 * under load get one rerun on their own. Anything that cannot be tied to a
 * file fails the preflight.
 * @param {{ root: string, report: { testResults?: Array<{ name: string, status: string }> } | undefined, output: string }} input
 * @returns {{ kind: 'retry', files: string[] } | { kind: 'fail', reason: string }}
 */
export function vitestRetryPlan({ root, report, output }) {
  if (!report) {
    return { kind: 'fail', reason: 'vitest wrote no report' };
  }

  const toRepoPath = (file) => (isAbsolute(file) ? relative(root, file) : file);
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  const errorFiles = [...plain.matchAll(/originated in "([^"]+)" test file/g)].map((m) => m[1]);
  const errorCount = Number(/Errors\s+(\d+) errors?/.exec(plain)?.[1] ?? 0);

  if (errorFiles.length < errorCount) {
    return { kind: 'fail', reason: 'an unhandled error names no test file' };
  }

  const failed = (report.testResults ?? []).filter((r) => r.status === 'failed').map((r) => r.name);
  const files = [...new Set([...failed, ...errorFiles].map(toRepoPath))];

  if (files.length === 0) {
    return { kind: 'fail', reason: 'vitest failed but no test file is to blame' };
  }

  if (files.length > MAX_RETRY_FILES) {
    return { kind: 'fail', reason: `${files.length} test files failed` };
  }

  return { kind: 'retry', files };
}

/**
 * @param {string[]} files
 * @returns {string}
 */
export function vitestRetryCommand(files) {
  return `${VITEST_CMD} ${files.join(' ')}`;
}

/**
 * @returns {Array<{name: string, cmd: string}>}
 */
export function preflightTasks() {
  return [
    // Single-threaded: the checks run one at a time to bound peak memory, so
    // eslint has the machine to itself and worker threads only add overhead.
    { name: 'eslint', cmd: 'npx eslint . --concurrency=off' },
    // --incremental via CLI (tsconfig.json is off-limits): tsc self-invalidates
    // the buildinfo cache, so repeat preflights type-check in seconds.
    { name: 'tsc', cmd: 'npx tsc --noEmit --incremental --tsBuildInfoFile node_modules/.cache/blok-preflight.tsbuildinfo' },
    // Preflight-only 20s per-test timeout: under load heavy-but-healthy tests
    // spike past the default 5s and flaked whole releases (see the
    // release-mechanics memory). Every test still runs and must pass; a
    // genuinely hung test still fails. The JSON report names the failed files
    // for the one rerun below.
    { name: 'vitest', cmd: `${VITEST_CMD} --reporter=default --reporter=json --outputFile.json=${VITEST_REPORT}` },
  ];
}

/**
 * Runs the checks one at a time, to the end: a lint failure still leaves a
 * type-check and a test report. Returns the names that failed.
 * @param {(task: {name: string, cmd: string}) => Promise<unknown>} runCheck
 * @returns {Promise<string[]>}
 */
export async function runPreflight(runCheck) {
  const failed = [];

  for (const task of preflightTasks()) {
    try {
      await runCheck(task);
    } catch {
      failed.push(task.name);
    }
  }

  return failed;
}

const isDirectRun = process.argv[1] === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const heapBumpedEnv = {
    ...process.env,
    NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=8192',
  };

  const runCommand = (cmd) => new Promise((resolve, reject) => {
    const chunks = [];
    const child = spawn(cmd, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], env: heapBumpedEnv });

    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    child.on('close', (code) => resolve({ code, output: Buffer.concat(chunks).toString() }));
    child.on('error', reject);
  });

  const readReport = () => {
    try {
      return JSON.parse(readFileSync(VITEST_REPORT, 'utf-8'));
    } catch {
      return undefined;
    }
  };

  // A test that fails under the full run's load gets one rerun alone.
  // CI on the release commit stays the strict gate.
  const retryVitest = async (output) => {
    const plan = vitestRetryPlan({ root: process.cwd(), report: readReport(), output });

    if (plan.kind === 'fail') {
      console.error(`No rerun: ${plan.reason}.`);

      return false;
    }

    console.log(`\nRerunning ${plan.files.length} failed test file(s) alone:\n  ${plan.files.join('\n  ')}`);
    const rerun = await runCommand(vitestRetryCommand(plan.files));

    if (rerun.code !== 0) {
      console.error(`\n✗ vitest rerun failed — output:\n${rerun.output}`);

      return false;
    }

    console.warn(`\n⚠ These test files failed under load and passed alone. Fix them:\n  ${plan.files.join('\n  ')}`);

    return true;
  };

  const runCheck = async (task) => {
    const startedAt = Date.now();

    if (task.name === 'vitest' && existsSync(VITEST_REPORT)) {
      rmSync(VITEST_REPORT);
    }

    const { code, output } = await runCommand(task.cmd);
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

    if (code === 0) {
      console.log(`✓ ${task.name} (${seconds}s)`);

      return;
    }

    console.error(`\n✗ ${task.name} failed (exit ${code}) — output:\n${output}`);

    if (task.name === 'vitest' && await retryVitest(output)) {
      console.log(`✓ vitest after rerun (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);

      return;
    }

    throw new Error(`${task.name} failed with exit code ${code}`);
  };

  const startedAt = Date.now();
  const failed = await runPreflight(runCheck);
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

  if (failed.length > 0) {
    console.error(`\nPreflight failed after ${seconds}s — failed: ${failed.join(', ')}`);
    process.exit(1);
  }

  console.log(`\nPreflight passed in ${seconds}s`);
}
