// Signs every binary Blok ships inside its bundle, so the .app can be notarised.
//
// The app is a distribution, not a single executable: Node, Postgres and its
// extensions, SeaweedFS, git and a llama build travel in Contents/Resources.
// Apple signs from the inside out — every nested Mach-O first, the .app last —
// and refuses to notarise a bundle holding one unsigned or ad-hoc binary.
//
// `codesign --deep` is NOT used on purpose: Apple documents it as unsuitable
// for exactly this shape, since it applies one set of entitlements to every
// nested target and silently skips cases. Each binary is signed on its own.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Every regular file under `root`, symlinks left alone: they carry no code. */
function* files(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

/** Mach-O or not. A shell script is executable and must NOT be signed. */
const isMachO = (path) => {
  const { status, stdout } = spawnSync('file', ['-b', path], { encoding: 'utf8' });
  return status === 0 && stdout.includes('Mach-O');
};

export function signBundledBinaries(appPath, identity, entitlements) {
  const resources = join(appPath, 'Contents/Resources');
  const targets = [];
  for (const path of files(resources)) {
    const mode = statSync(path).mode;
    // A library need not be executable; an executable need not be a library.
    if (!(mode & 0o111) && !/\.(dylib|so|node)$/.test(path)) continue;
    if (isMachO(path)) targets.push(path);
  }
  for (const target of targets) {
    execFileSync('codesign', [
      '--force', '--timestamp', '--options', 'runtime',
      '--entitlements', entitlements, '--sign', identity, target,
    ], { stdio: ['ignore', 'ignore', 'inherit'] });
  }
  return targets.length;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const [app, identity, entitlements] = process.argv.slice(2);
  if (!app || !identity || !entitlements) {
    console.error('usage: sign-bundled-runtime.mjs <Blok.app> <identity> <entitlements.plist>');
    process.exit(2);
  }
  const started = Date.now();
  const count = signBundledBinaries(app, identity, entitlements);
  console.log(`${count} binaires signés en ${Math.round((Date.now() - started) / 1000)} s`);
}
