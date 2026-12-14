import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `deploy/backup.sh` stops every writer and refuses the backup unless each one
 * exited 0:
 *
 *     ./stack.sh stop "$service"
 *     [[ "$exit_code" == 0 ]] || { echo "...refusing incomplete backup"; exit 1; }
 *
 * The web service runs the official nginx image, which declares
 * `STOPSIGNAL SIGQUIT` — a GRACEFUL shutdown that waits for open connections.
 * With `proxy_read_timeout 1h` and a collaboration WebSocket per editor, nginx
 * never drains inside the grace period, Docker kills it, and the container
 * exits 137. So the backup fails whenever anyone is connected.
 *
 * That is not a backup bug: `upgrade.sh` runs `backup.sh` between the build and
 * `up -d`, under `set -euo pipefail`. A refused backup also skips the deploy,
 * leaving the instance on its old images with no sign that anything failed.
 *
 * nginx treats SIGTERM as a FAST shutdown and exits 0, so the stop signal is
 * declared next to the service rather than left to the image.
 */
const COMPOSE_FILES = ['deploy/compose.yaml', 'deploy/compose.images.yaml'];

/** The lines of one service block, up to the next service at the same indent. */
const serviceBlock = (compose: string, service: string): string[] => {
  const lines = compose.split('\n');
  const start = lines.indexOf(`  ${service}:`);

  expect(start, `${service} is declared`).toBeGreaterThan(-1);

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}\S/.test(line) || /^\S/.test(line));

  return end === -1 ? rest : rest.slice(0, end);
};

describe('a backup can always stop the web container', () => {
  it.each(COMPOSE_FILES)('%s declares a fast stop signal for web', (file) => {
    const block = serviceBlock(readFileSync(file, 'utf8'), 'web');

    // Without this, `backup.sh` refuses the backup — and `upgrade.sh` silently
    // skips the deploy with it.
    expect(block.map((line) => line.trim())).toContain('stop_signal: SIGTERM');
  });

  it('stops the service the backup actually waits on', () => {
    const backup = readFileSync('deploy/backup.sh', 'utf8');

    // The law above is only worth enforcing while web is one of the writers
    // backup.sh stops and demands a clean exit from.
    expect(backup).toContain('refusing incomplete backup');
    expect(backup).toMatch(/writers=\([^)]*\bweb\b/);
  });
});
