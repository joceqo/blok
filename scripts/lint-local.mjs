// Lint working-tree contents, including staged edits and new files.
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { createRequire } from 'node:module';

const gitPaths = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
const write = process.argv[2] === '--write';
const requested = process.argv.slice(write ? 3 : 2);
const paths = requested.length ? requested : [...new Set([
  ...gitPaths('diff', '--name-only', '--diff-filter=ACMRT', '-z', 'HEAD', '--'),
  ...gitPaths('ls-files', '--others', '--exclude-standard', '-z'),
])].filter(file => /\.(?:[cm]?[jt]sx?|css|jsonc?)$/i.test(file) && lstatSync(file, { throwIfNoEntry: false })?.isFile());

if (paths.length === 0) {
  console.log('No changed source files to lint.');
}

const options = write ? ['--write'] : [];
if (requested.length === 0) options.push('--no-errors-on-unmatched');

const biome = createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome');
for (let offset = 0; offset < paths.length; offset += 100) {
  const files = paths.slice(offset, offset + 100);
  const result = spawnSync(process.execPath, [biome, 'lint', ...options, '--', ...files], {
    stdio: 'inherit',
    env: { ...process.env, RAYON_NUM_THREADS: '2' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
