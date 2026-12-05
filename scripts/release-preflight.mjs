/**
 * Run the release checks one at a time to bound peak memory. Collect failures
 * so a lint error still leaves a type-check and test report.
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function preflightTasks() {
  return [
    { name: 'eslint', cmd: 'npx eslint . --concurrency=off' },
    { name: 'tsc', cmd: 'npx tsc --noEmit --incremental --tsBuildInfoFile node_modules/.cache/blok-preflight.tsbuildinfo' },
    { name: 'vitest', cmd: 'npx vitest run --project=unit --project=unit-angular --testTimeout=20000' },
  ];
}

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

  const runCheck = (task) => new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const env = task.name === 'vitest' ? process.env : heapBumpedEnv;
    const child = spawn(task.cmd, { shell: true, stdio: 'inherit', env });

    child.on('close', (code) => {
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

      if (code === 0) {
        console.log(`✓ ${task.name} (${seconds}s)`);
        resolve(undefined);
      } else {
        console.error(`\n✗ ${task.name} failed (exit ${code})`);
        reject(new Error(`${task.name} failed with exit code ${code}`));
      }
    });
    child.on('error', (error) => {
      console.error(error.message);
      reject(error);
    });
  });

  const startedAt = Date.now();
  const failed = await runPreflight(runCheck);
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

  if (failed.length > 0) {
    console.error(`\nPreflight failed after ${seconds}s — failed: ${failed.join(', ')}`);
    process.exit(1);
  }

  console.log(`\nPreflight passed in ${seconds}s`);
}
