import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, join, sep } from 'node:path';
import { createRpcClient, type RpcClient } from './rpc.ts';

/**
 * A directory whose entries REPLACE the CLI instead of pointing at it. Such a
 * wrapper can swallow what we write to the child's stdin, which is how a
 * prompt reached the model as zero input tokens.
 */
function standsInForTheCli(directory: string): boolean {
  return directory.split(sep).some((part) => part.includes('cmux-cli-shims'));
}

const isFile = (path: string): boolean => {
  try { return statSync(path).isFile(); } catch { return false; }
};

/** The environment variable that names the binary outright. */
export const overrideKeyFor = (provider: string): string => `BLOK_AGENT_${provider.toUpperCase()}_COMMAND`;

/**
 * Which binary to run. PATH order is a property of the machine, not a
 * decision, so the caller can always name one instead.
 */
export function resolveAgentBinary(provider: string, env: NodeJS.ProcessEnv): string {
  const key = overrideKeyFor(provider);
  const named = env[key];
  if (named) {
    if (!isFile(named)) throw new Error(`${key} ne désigne pas un exécutable : ${named}`);
    return named;
  }

  const found = (env.PATH ?? '').split(delimiter)
    .filter((directory) => directory && !standsInForTheCli(directory))
    .map((directory) => join(directory, provider))
    .find(isFile);

  if (found === undefined) {
    throw new Error(
      `Blok n’a pas trouvé le CLI ${provider}. Installe-le et mets-le dans le PATH, ou nomme-le avec ${key}.`
    );
  }
  return found;
}

export interface LaunchedAgent {
  rpc: RpcClient;
  stop(): void;
}

/**
 * Starts `codex app-server` and speaks JSON-RPC to it. The process stays up:
 * its threads ARE the conversations' memory, and killing it between questions
 * is what made every answer forget the one before.
 */
export async function launchAgent(options: {
  provider?: string;
  env?: NodeJS.ProcessEnv;
  onStderr?(line: string): void;
}): Promise<LaunchedAgent> {
  const provider = options.provider ?? 'codex';
  const env = options.env ?? process.env;
  const binary = resolveAgentBinary(provider, env);
  // The child must not find the wrapper either, or it reappears through
  // anything the CLI shells out to.
  const path = (env.PATH ?? '').split(delimiter).filter((d) => d && !standsInForTheCli(d)).join(delimiter);

  const child = spawn(binary, ['app-server'], { env: { ...env, PATH: path }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    for (const line of chunk.split('\n')) if (line.trim()) options.onStderr?.(line);
  });

  const rpc = createRpcClient({ input: child.stdout, output: child.stdin });
  child.on('exit', (code) => rpc.close(`Le CLI ${provider} s’est arrêté (code ${code ?? 'inconnu'})`));

  await rpc.call('initialize', { clientInfo: { name: 'blok', title: 'Blok', version: '1.0.0' } });

  return {
    rpc,
    stop() { rpc.close('Service arrêté'); child.kill(); },
  };
}
