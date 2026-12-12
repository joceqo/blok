import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { embeddingEngineEnv } from './embedding-engine.ts';

void test('hands the shell the bundled llama-server and the weights the Settings install', async () => {
  const resources = await mkdtemp(join(tmpdir(), 'blok-engine-'));
  try {
    const server = join(resources, 'embedding-engine', 'llama-b12823', 'llama-server');
    await mkdir(join(resources, 'embedding-engine', 'llama-b12823'), { recursive: true });
    await writeFile(server, '');
    assert.deepEqual(embeddingEngineEnv(resources, '/Users/joce'), {
      BLOK_EMBEDDING_SERVER: server,
      BLOK_EMBEDDING_MODEL: '/Users/joce/Library/Caches/Blok/embedding-trial/v1/qwen.gguf',
    });
  } finally { await rm(resources, { recursive: true, force: true }); }
});

void test('a build without the engine offers no local search', async () => {
  const resources = await mkdtemp(join(tmpdir(), 'blok-engine-'));
  try {
    assert.deepEqual(embeddingEngineEnv(resources, '/Users/joce'), {});
  } finally { await rm(resources, { recursive: true, force: true }); }
});
