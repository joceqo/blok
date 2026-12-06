import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { arch, homedir, platform, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const GiB = 1024 ** 3;
export const modelDir = join(homedir(), 'Library/Caches/Blok/embedding-trial/v1');
const embedded = join(dirname(process.execPath), '../embedding-engine/llama-embedding');
export const runner = existsSync(embedded) ? embedded : join(modelDir, 'llama-embedding');
export const models = {
  harrier: { bytes: 639448320, sha: 'ba2c9408f82cfdb73aaf70aaea9f125f3fb24c5e76ce0efb469e1530e5ec53e4',
    url: 'https://huggingface.co/mradermacher/harrier-oss-v1-0.6b-GGUF/resolve/d79decec1ab9442e969e79804515b9c31683d30e/harrier-oss-v1-0.6b.Q8_0.gguf' },
  qwen: { bytes: 639150592, sha: '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439',
    url: 'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf' },
};
export function assess({supported, ram, pressure, available}, phase = 'start') {
  if (!supported || ram < 16 * GiB) return 'unsupported';
  // Leave room for the encoder itself without repeatedly starting and killing it.
  const reserve = phase === 'running' ? 1.5 * GiB : 3 * GiB;
  if (pressure !== 1 || !Number.isFinite(available) || available < reserve) return 'busy';
  return 'ready';
}
export async function machineState(phase = 'start') {
  const supported = platform() === 'darwin' && arch() === 'arm64';
  const ram = totalmem();
  if (!supported || ram < 16 * GiB) return 'unsupported';
  try {
    const [level, stats] = await Promise.all([execute('/usr/sbin/sysctl', ['-n','kern.memorystatus_vm_pressure_level']),
      execute('/usr/bin/vm_stat', [], {env:{LC_ALL:'C'}})]);
    const count = key => Number(new RegExp(key + ':\\s+(\\d+)').exec(stats.stdout)?.[1]);
    const page = Number(/page size of (\d+) bytes/.exec(stats.stdout)?.[1]);
    // Count free pages and the reclaimable file-backed portion of inactive pages.
    const available = page * (count('Pages free') + Math.min(count('Pages inactive'), count('File-backed pages')));
    return assess({supported, ram, pressure:Number(level.stdout.trim()), available}, phase);
  } catch { return 'busy'; }
}
export const paused = 'Indexation locale en pause : la mémoire disponible est insuffisante. Les lots terminés sont conservés.';
export const unsupported = 'Cet essai local nécessite un Mac Apple Silicon avec au moins 16 Gio.';
export async function withMemoryBudget(work, sample = machineState, wait = delay, retryMs = 5000) {
  // Each invocation owns one bounded batch. Stop its process on pressure and retry the same batch.
  for (let attempt = 0; attempt < 7; attempt++) {
    const state = await sample();
    if (state === 'unsupported') throw new Error(unsupported);
    if (state === 'ready') {
      const controller = new AbortController();
      let stopped = false;
      let timer;
      const monitor = async () => {
        if (await sample('running') !== 'ready') controller.abort();
        else if (!stopped) timer = setTimeout(monitor, 500);
      };
      timer = setTimeout(monitor, 500);
      try {
        const value = await work(controller.signal);
        if (!controller.signal.aborted) return value;
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally { stopped = true; clearTimeout(timer); }
    }
    if (attempt < 6) await wait(retryMs);
  }
  throw new Error(paused);
}
export async function status() {
  const state = await machineState();
  const installed = {};
  for (const [name, model] of Object.entries(models)) {
    installed[name] = (await stat(join(modelDir, name + '.gguf')).catch(() => null))?.size === model.bytes;
  }
  return {state, installed, engine:existsSync(runner)};
}
export async function downloadVerified(model, dest, fetcher = fetch) {
  const temp = dest + '.' + randomUUID() + '.part';
  const hash = createHash('sha256');
  let size = 0;
  try {
    const response = await fetcher(model.url, {signal:AbortSignal.timeout(15 * 60 * 1000)});
    if (!response.ok || !response.body) throw new Error('Téléchargement du modèle indisponible.');
    const verify = new Transform({transform(chunk, _, next) {
      size += chunk.length;
      if (size > model.bytes) return next(new Error('Taille du téléchargement inattendue.'));
      hash.update(chunk);
      next(null, chunk);
    }});
    await pipeline(response.body, verify, createWriteStream(temp, {flags:'wx', mode:0o600}));
    if (size !== model.bytes || hash.digest('hex') !== model.sha) throw new Error('Empreinte du modèle invalide.');
    await rename(temp, dest);
  } finally { await rm(temp, {force:true}); }
}
export async function install(name) {
  if (!Object.hasOwn(models, name)) throw new Error('Modèle inconnu.');
  const info = await status();
  if (info.state === 'unsupported') throw new Error(unsupported);
  if (info.installed[name]) return info;
  if (info.state !== 'ready') throw new Error('Téléchargement différé : mémoire insuffisante pour utiliser le modèle.');
  if (!info.engine) throw new Error('Le moteur local manque dans cette distribution de Blok.');
  await mkdir(modelDir, {recursive:true});
  const disk = await statfs(modelDir);
  if (disk.bavail * disk.bsize < models[name].bytes + 256 * 1024 ** 2) throw new Error('Espace disque insuffisant pour le modèle.');
  await downloadVerified(models[name], join(modelDir, name + '.gguf'));
  return status();
}
