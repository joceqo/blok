import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The search by meaning on this Mac: the llama.cpp server bundled with the app, and the weights the
 * Settings download into the trial's cache (the same Qwen3-Embedding-0.6B Q8 file). The shell starts
 * the server only while it reads pages or a question, so a build without it simply offers no local search.
 */
export function embeddingEngineEnv(resources: string, home: string): Record<string, string> {
  const server = join(resources, 'embedding-engine', 'llama-b12823', 'llama-server');
  if (!existsSync(server)) return {};
  return {
    BLOK_EMBEDDING_SERVER: server,
    BLOK_EMBEDDING_MODEL: join(home, 'Library/Caches/Blok/embedding-trial/v1/qwen.gguf'),
  };
}
