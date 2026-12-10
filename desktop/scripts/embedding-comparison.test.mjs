import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const runner = fileURLToPath(new URL('../runtime/embedding-trial/compare.mjs', import.meta.url));

test('compares API profiles, keeps the serving profile across failures and replays cached vectors', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'blok-embedding-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mock = join(dir, 'provider.mjs');
  await writeFile(mock, `
    globalThis.fetch = async (url, options) => {
      const host = new URL(url).hostname;
      const expected = host === 'opencode.ai' ? 'console-test' : 'openai-test';
      if (!['api.openai.com','opencode.ai'].includes(host) || options.headers.Authorization !== 'Bearer ' + expected)
        throw new Error('wrong destination or key');
      if (process.env.FAIL_PROVIDER === host) return new Response(null, {status: 429});
      if (process.env.NO_NETWORK) throw new Error('unexpected request during replay');
      const { input, dimensions, model } = JSON.parse(options.body);
      const data = input.map((text,index) => {
        const embedding = Array(dimensions).fill(0);
        embedding[text.length % dimensions] = 1;
        return { index, embedding };
      }).reverse();
      return Response.json({ model, data, usage: {total_tokens: input.length} });
    };`);
  async function run(args, overrides = {}) {
    const result = await execute(process.execPath, ['--import', mock, runner, ...args], {
      env: { BLOK_EMBEDDING_TRIAL_DIR: dir, OPENAI_API_KEY: 'openai-test', OPENCODE_API_KEY: 'console-test', ...overrides },
    });
    return JSON.parse(result.stdout);
  }
  await assert.rejects(run(['openai','opencode'], {FAIL_PROVIDER:'opencode.ai'}), /HTTP 429/);
  await assert.rejects(run(['--activate','opencode']), /ENOENT/);
  const r = await run(['openai','opencode']);
  assert.equal(r.baseline.indexing.computed, 0);
  assert.equal(r.candidate.indexing.tokens, 30);
  assert.equal(r.baseline.indexing.fullBuild.computed, 30);
  assert.equal(r.candidate.replay.tokens, 35);
  assert.equal(r.labelled, 30);
  assert.equal(r.absent, 5);
  assert.equal(r.deltaPoints, 0);
  for (const name of ['openai', 'opencode', 'openai']) {
    await run(['--activate',name]);
    const result = await run(['--replay-active'], {NO_NETWORK:'yes'});
    assert.equal(result.name, name);
    assert.equal(result.indexing.computed + result.replay.computed, 0);
    assert.deepEqual(result.cases, r.baseline.cases);
  }
  // Evict one candidate passage to exercise partial recovery while the incumbent serves.
  const fixture = JSON.parse(await readFile(new URL('../runtime/embedding-trial/corpus.json', import.meta.url)));
  const digest = createHash('sha256').update(fixture.documents.sortie).digest('hex');
  await rm(join(dir, 'opencode-' + r.candidate.profileId, digest + '.json'));
  await assert.rejects(run(['openai','opencode'], {FAIL_PROVIDER:'opencode.ai'}), /HTTP 429/);
  assert.equal((await run(['--replay-active'], {NO_NETWORK:'yes'})).name, 'openai');
  const recovered = await run(['openai','opencode']);
  assert.equal(recovered.candidate.indexing.computed, 1);
  assert.deepEqual(recovered.candidate.indexing.fullBuild, r.candidate.indexing.fullBuild);
  assert.equal(recovered.candidate.replay.computed, 0);
  const report = await readFile(join(dir, 'comparison-' + r.corpus + '-openai-opencode.json'), 'utf8');
  assert.ok(!report.includes('console-test') && !report.includes('openai-test'));
});

import { assess, downloadVerified, withMemoryBudget } from '../runtime/embedding-trial/machine.mjs';

test('eligibility, deferred batches and memory pressure during an active batch', async () => {
  const gib = 1024 ** 3;
  const normal = {supported:true,ram:16*gib,pressure:1,available:4*gib};
  assert.equal(assess(normal),'ready');
  for (const update of [{ram:8*gib},{supported:false}]) assert.equal(assess({...normal,...update}),'unsupported');
  for (const update of [{pressure:2},{pressure:4},{available:2*gib},{available:NaN}])
    assert.equal(assess({...normal,...update}),'busy');
  assert.equal(assess({...normal,available:2*gib},'running'),'ready');
  assert.equal(assess({...normal,available:1.4*gib},'running'),'busy');
  assert.equal(assess({...normal,pressure:2},'running'),'busy');
  let runs = 0, waits = 0;
  const states = ['busy','ready','busy','ready'];
  const value = await withMemoryBudget(async signal => {
    if (++runs === 2) return 42;
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('stopped')), {once:true}));
  }, async()=>states.shift() ?? 'ready', async()=>{ waits++; });
  assert.equal(value,42);
  assert.equal(runs,2);
  assert.equal(waits,2);
  await assert.rejects(withMemoryBudget(()=>assert.fail(),async()=>'busy',async()=>{}),/en pause/);
  await assert.rejects(withMemoryBudget(()=>assert.fail(),async()=>'unsupported',async()=>{}),/16 Gio/);
});

test('an incomplete or corrupt download preserves the previous model', async t => {
  const dir = await mkdtemp(join(tmpdir(),'blok-model-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const dest = join(dir,'weights');
  await writeFile(dest,'prior');
  const model = {url:'https://example.invalid',bytes:5,sha:createHash('sha256').update('model').digest('hex')};
  for (const content of ['bad','wrong','excess']) {
    await assert.rejects(downloadVerified(model,dest,async()=>new Response(content)),/invalide|inattendue/);
    assert.equal(await readFile(dest,'utf8'),'prior');
  }
  await downloadVerified(model,dest,async()=>new Response('model'));
  assert.equal(await readFile(dest,'utf8'),'model');
});
