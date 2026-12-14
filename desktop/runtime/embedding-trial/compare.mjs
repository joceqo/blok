// Runs only against the fixed French fixture. Node 22+; no package dependencies.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { modelDir, models, runner, status, install, withMemoryBudget } from './machine.mjs';

const store = process.env.BLOK_EMBEDDING_TRIAL_DIR ||
  join(homedir(), 'Library/Application Support/Blok/embedding-trial');
const digest = value => createHash('sha256').update(value).digest('hex');
const prompt = 'Instruct: Given a question, retrieve passages that answer it.\nQuery: ';
const profiles = {
  harrier: { dimensions: 1024, weights: 'harrier', revision: models.harrier.sha },
  qwen: { dimensions: 1024, weights: 'qwen', revision: models.qwen.sha },
  openai: { dimensions: 1536, url: 'https://api.openai.com/v1/embeddings', key: 'OPENAI_API_KEY', model: 'text-embedding-3-small' },
  opencode: { dimensions: 1536, url: 'https://opencode.ai/inference/openai/v1/embeddings', key: 'OPENCODE_API_KEY', model: 'text-embedding-3-small' },
};
function measuredProcess(args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/time', args, { detached:true, stdio:['ignore','pipe','pipe'],
      env:{HOME:homedir(), PATH:'/usr/bin:/bin', LC_ALL:'C'} });
    const terminate = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    const timeout = setTimeout(terminate, 90000);
    signal.addEventListener('abort', terminate, {once:true});
    if (signal.aborted) terminate();
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; if (stdout.length > 4 * 1024 ** 2) terminate(); });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-65536); });
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', terminate);
      if (code === 0) resolve({stdout, stderr});
      else reject(new Error('Calcul local interrompu. Vérifiez l’installation du modèle dans les réglages.'));
    });
  });
}
async function encode(profile, inputs, metrics) {
  if (profile.weights) {
    const args = ['-l', runner, '--offline', '-m',
      join(modelDir, profile.weights + '.gguf'), '--pooling', 'last', '--embd-normalize', '2',
      '--embd-output-format', 'array', '--embd-separator', '<#sep#>', '-c', '2048', '-ub', '512',
      '-p', inputs.join('<#sep#>')];
    const output = await withMemoryBudget(signal => measuredProcess(args, signal));
    const rss = /([0-9]+)\s+maximum resident set size/.exec(output.stderr);
    if (rss) metrics.peakRss = Math.max(metrics.peakRss ?? 0, Number(rss[1]));
    const footprint = /([0-9]+)\s+peak memory footprint/.exec(output.stderr);
    if (footprint) metrics.peakBytes = Math.max(metrics.peakBytes ?? 0, Number(footprint[1]));
    return JSON.parse(output.stdout);
  }
  const key = process.env[profile.key];
  if (!key) throw new Error('Clé requise pour ce fournisseur (' + profile.key + ').');
  const response = await fetch(profile.url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: profile.model, input: inputs, dimensions: profile.dimensions }),
  });
  if (!response.ok) throw new Error('Le fournisseur d’embeddings a renvoyé HTTP ' + response.status);
  const body = await response.json();
  if (body.model && body.model !== profile.model) throw new Error('Modèle retourné inattendu.');
  const ordered = body.data.toSorted((a, b) => a.index - b.index);
  if (ordered.some((item, i) => item.index !== i)) throw new Error('Ordre des vecteurs API invalide.');
  if (Number.isFinite(body.usage?.total_tokens)) metrics.tokens = (metrics.tokens ?? 0) + body.usage.total_tokens;
  return ordered.map(item => item.embedding);
}
function validate(vectors, count, dimensions) {
  if (!Array.isArray(vectors) || vectors.length !== count || vectors.some(vector =>
    !Array.isArray(vector) || vector.length !== dimensions || !vector.every(Number.isFinite) ||
    Math.abs(vector.reduce((sum, x) => sum + x * x, 0) - 1) > 0.002)) {
    throw new Error('Nombre, dimension ou normalisation des vecteurs inattendus.');
  }
}
async function save(path, value) {
  const temp = path + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await rename(temp, path);
}
async function vectorsFor(dir, profile, inputs) {
  const metrics = { computed: 0, peakBytes: null, tokens: null };
  const start = performance.now();
  const vectors = new Map();
  const missing = [];
  for (const input of new Set(inputs)) {
    try {
      const vector = JSON.parse(await readFile(join(dir, digest(input) + '.json'), 'utf8'));
      validate([vector], 1, profile.dimensions);
      vectors.set(input, vector);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing.push(input);
    }
  }
  for (let offset = 0; offset < missing.length; offset += 12) {
    const batch = missing.slice(offset, offset + 12);
    const result = await encode(profile, batch, metrics);
    validate(result, batch.length, profile.dimensions);
    for (const [i, input] of batch.entries()) {
      await save(join(dir, digest(input) + '.json'), result[i]);
      vectors.set(input, result[i]);
    }
    metrics.computed += batch.length;
  }
  return { vectors: inputs.map(input => vectors.get(input)), ...metrics, ms: Math.round(performance.now() - start) };
}
function identity(profile) {
  const recipe = profile.weights ? ['llama-b12823','last','L2',2048,512,prompt] : ['plain',1];
  return digest(JSON.stringify([profile, recipe]));
}
async function trial(name, fixture) {
  const profile = profiles[name];
  const profileId = identity(profile);
  const dir = join(store, name + '-' + profileId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const ids = Object.keys(fixture.documents);
  const documents = await vectorsFor(dir, profile, Object.values(fixture.documents));
  const manifest = Object.fromEntries(ids.map(id => [id, digest(fixture.documents[id])]));
  const snapshot = digest(JSON.stringify(manifest));
  await save(join(dir, 'index-' + snapshot + '.json'), { profileId, manifest });
  const measurementPath = join(dir, 'full-build-' + snapshot + '.json');
  if (documents.computed === ids.length) {
    const { vectors: _vectors, ...measurement } = documents;
    await save(measurementPath, measurement);
  }
  const questions = await vectorsFor(dir, profile, fixture.questions.map(([q]) => profile.weights ? prompt + q : q));
  const cases = fixture.questions.map(([question, expected], i) => {
    const query = questions.vectors[i];
    const ranked = documents.vectors.map((v, j) => ({
      id: ids[j], score: v.reduce((sum, x, k) => sum + x * query[k], 0),
    })).sort((a, b) => b.score - a.score);
    return { question, expected, first: ranked[0].id,
      rank: expected === null ? null : 1 + ranked.findIndex(row => row.id === expected) };
  });
  const { vectors: _docs, ...indexing } = documents;
  try {
    indexing.fullBuild = JSON.parse(await readFile(measurementPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { vectors: _queries, ...replay } = questions;
  return { name, profileId, indexing, replay, correct: cases.filter(c => c.rank === 1).length,
    top3: cases.filter(c => c.rank !== null && c.rank <= 3).length, cases };
}
async function main() {
  const names = process.argv.slice(2);
  if (names.length === 1 && names[0] === '--status') {
    console.log(JSON.stringify(await status()));
    return;
  }
  if (names.length === 2 && names[0] === '--install') {
    console.log(JSON.stringify(await install(names[1])));
    return;
  }
  if (names.length === 2 && names[0] === '--probe' && Object.hasOwn(models, names[1])) {
    const profile = profiles[names[1]];
    const documents = [
      ['Départ volontaire', 'Lorsqu’un salarié démissionne, il remet son badge et son ordinateur aux ressources humaines.'],
      ['Notes de frais', 'Les billets de train et les factures d’hôtel sont remboursés sur présentation des justificatifs.'],
      ['Incident informatique', 'Si votre poste de travail tombe en panne, ouvrez un ticket auprès du support technique.'],
      ['Congés annuels', 'Les demandes de vacances sont soumises au responsable pour validation.'],
    ];
    const questions = [
      ['Que rendre quand je quitte l’entreprise ?', documents[0][0]],
      ['Comment récupérer l’argent de mon déplacement ?', documents[1][0]],
      ['À qui signaler que mon ordinateur ne démarre plus ?', documents[2][0]],
      ['Quelle indemnité reçoit un salarié démissionnaire ?', null],
    ];
    const started = performance.now();
    const inputs = [...documents.map(d => d[1]), ...questions.map(q => prompt + q[0])];
    const vectors = await encode(profile, inputs, {});
    validate(vectors, inputs.length, profile.dimensions);
    const matches = questions.map(([question, expected], i) => {
      const query = vectors[documents.length + i];
      const [best] = documents.map(([found], j) => ({found,
        similarity: vectors[j].reduce((sum,x,k) => sum + x * query[k], 0)})).sort((a,b) => b.similarity - a.similarity);
      return {question, expected, ...best};
    });
    console.log(JSON.stringify({model:names[1], dimension:profile.dimensions, elapsedMs:Math.round(performance.now()-started), matches}));
    return;
  }
  const fixture = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8'));
  if (fixture.questions.some(([,id]) => id !== null && !Object.hasOwn(fixture.documents, id))) {
    throw new Error('Passage attendu absent du corpus.');
  }
  const corpus = digest(JSON.stringify(fixture));
  const active = join(store, 'active-' + corpus + '.json');
  if (names[0] === '--activate' && names.length === 2 && Object.hasOwn(profiles, names[1])) {
    const ready = JSON.parse(await readFile(join(store, 'evaluated-' + corpus + '-' + names[1] + '.json'), 'utf8'));
    if (ready.name !== names[1] || ready.corpus !== corpus || ready.profileId !== identity(profiles[names[1]])) throw new Error('Index évalué incompatible.');
    await save(active, ready);
    console.log(JSON.stringify(ready));
    return;
  }
  if (names[0] === '--replay-active' && names.length === 1) {
    const selected = JSON.parse(await readFile(active, 'utf8'));
    if (!Object.hasOwn(profiles, selected.name) || selected.corpus !== corpus) throw new Error('Profil actif incompatible.');
    if (identity(profiles[selected.name]) !== selected.profileId) throw new Error('Profil modifié, relancez la comparaison.');
    console.log(JSON.stringify(await trial(selected.name, fixture)));
    return;
  }
  if (names.length !== 2 || new Set(names).size !== 2 || names.some(name => !Object.hasOwn(profiles, name))) {
    throw new Error('Choisissez deux profils distincts parmi harrier, qwen, openai et opencode.');
  }
  const baseline = await trial(names[0], fixture);
  const candidate = await trial(names[1], fixture);
  const labelled = fixture.questions.filter(([,id]) => id !== null).length;
  const report = { corpus, documents: Object.keys(fixture.documents).length,
    labelled, absent: fixture.questions.length - labelled, baseline, candidate,
    deltaPoints: (candidate.correct - baseline.correct) * 100 / labelled,
    gained: candidate.cases.filter((c, i) => c.rank === 1 && baseline.cases[i].rank !== 1).map(c => c.question),
    lost: baseline.cases.filter((c, i) => c.rank === 1 && candidate.cases[i].rank !== 1).map(c => c.question) };
  await save(join(store, 'comparison-' + corpus + '-' + names.join('-') + '.json'), report);
  for (const { name, profileId } of [baseline, candidate]) {
    await save(join(store, 'evaluated-' + corpus + '-' + name + '.json'), { name, profileId, corpus });
  }
  console.log(JSON.stringify(report));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
