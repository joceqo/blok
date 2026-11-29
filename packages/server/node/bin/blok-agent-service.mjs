#!/usr/bin/env node
import { startAgentService } from '../dist/agent-service.mjs';

const args = process.argv.slice(2);
const read = (flag, fallback) => {
  const at = args.indexOf(flag);
  return at === -1 ? fallback : args[at + 1];
};

// Repeatable: the shell's webview and the published origin are not the same.
const allowedOrigins = args.flatMap((value, at) => (value === '--allow-origin' && args[at + 1] ? [args[at + 1]] : []));

const service = await startAgentService({
  host: read('--host', '127.0.0.1'),
  port: Number(read('--port', '0')),
  provider: read('--provider', 'codex'),
  ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { void service.stop().then(() => process.exit(0)); });
}
