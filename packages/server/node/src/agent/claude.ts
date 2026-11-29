import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveAgentBinary } from './launch.ts';
import { claudeWindows } from './claude-usage.ts';
import type { AgentLimits } from './session.ts';

const run = promisify(execFile);

/** Asks the Claude CLI who is signed in. Replaceable, so tests need no CLI. */
export type RunClaude = () => Promise<string>;

export const claudeStatusReader = (env: NodeJS.ProcessEnv = process.env): RunClaude => async () => {
  const binary = resolveAgentBinary('claude', env);
  const { stdout } = await run(binary, ['auth', 'status', '--json'], { timeout: 15_000 });
  return stdout;
};

/**
 * What Claude Code can say about its subscription: who is signed in, and on
 * which plan. It reports no quota — so none is returned, and the card shows
 * an account without a bar rather than a bar standing for nothing.
 */
export async function readClaudeAccount(read: RunClaude): Promise<AgentLimits | undefined> {
  let status: { loggedIn?: boolean; email?: string; orgName?: string; subscriptionType?: string };
  try {
    status = JSON.parse(await read()) as typeof status;
  } catch { return undefined; }

  if (status?.loggedIn !== true) return undefined;
  return {
    allowed: true,
    ...(typeof status.email === 'string' ? { email: status.email } : {}),
    ...(typeof status.orgName === 'string' ? { workspaceName: status.orgName } : {}),
    ...(typeof status.subscriptionType === 'string' ? { planType: status.subscriptionType } : {}),
  };
}

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

/**
 * The OAuth token Claude Code signed in with. It lives in the macOS keychain,
 * is read for one request and never written anywhere — not to disk, not to a
 * log, not into an error message.
 */
async function claudeToken(): Promise<string | undefined> {
  try {
    const { stdout } = await run('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 10_000 });
    const stored = JSON.parse(stdout) as { claudeAiOauth?: { accessToken?: string }; accessToken?: string };
    const token = stored?.claudeAiOauth?.accessToken ?? stored?.accessToken;
    return typeof token === 'string' && token.length > 0 ? token : undefined;
  } catch { return undefined; }
}

/**
 * What Claude Code's subscription has left. Its CLI reports no quota, so the
 * figures come from the same OAuth endpoint the CLI itself is signed in to —
 * an API that is not public, hence the deliberately forgiving reading: a
 * renamed field drops one window, it does not take the card down.
 */
export async function readClaudeUsage(fetchUsage: typeof fetch = fetch): Promise<AgentLimits['windows']> {
  const token = await claudeToken();
  if (token === undefined) return undefined;
  try {
    const response = await fetchUsage(USAGE_URL, {
      headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return undefined;
    const windows = claudeWindows(await response.json());
    return windows.length > 0 ? windows : undefined;
  } catch { return undefined; }
}
