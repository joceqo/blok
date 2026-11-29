import type { RpcClient } from './rpc.ts';

/**
 * Conversations held with the agent, each pinned to one app-server thread.
 *
 * A thread IS the context. Asking twice on the same thread is what makes the
 * second question know the first; starting a thread per question is what the
 * one-shot `codex exec` route did, and why nothing was ever remembered.
 */
/** What is left of the subscription, in terms a user can act on. */
export interface AgentLimits {
  /** How much of the current window is spent, when the CLI says. */
  usedPercent?: number;
  windowMinutes?: number;
  /** Unix seconds at which the window starts over. */
  resetsAt?: number;
  planType?: string;
  /** False once the plan refuses ordinary usage: waiting will not help. */
  allowed: boolean;
  credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: number | null };
  /** Each quota window this plan has. A plan may run several at once. */
  windows?: { name: string; usedPercent: number; resetsAt?: number }[];
  /** Whose subscription this is — a card says which account is being spent. */
  email?: string;
  workspaceName?: string;
}

export interface AgentSessions {
  ask(conversationId: string, text: string, options?: AskOptions): Promise<AgentAnswer>;
  account(): Promise<unknown>;
  limits(): Promise<AgentLimits>;
  /** The thread a conversation is pinned to, for the caller to persist. */
  threadOf(conversationId: string): string | undefined;
  forget(conversationId: string): void;
}

export interface AskOptions {
  /** A thread this conversation already owns, from a previous run of the app. */
  resumeThreadId?: string;
  onDelta?(piece: string): void;
  /** Where the agent may read. Defaults to nothing the user did not ask for. */
  cwd?: string;
}

export interface AgentAnswer {
  text: string;
  threadId: string;
}

export interface AgentSessionOptions {
  rpc: RpcClient;
  /** Instructions carried by every thread of this app. */
  baseInstructions?: string;
}

export function createAgentSessions(options: AgentSessionOptions): AgentSessions {
  const { rpc } = options;
  const threads = new Map<string, string>();
  /** One turn at a time per thread: the server owns the ordering, we follow it. */
  const queues = new Map<string, Promise<unknown>>();

  async function threadFor(conversationId: string, ask: AskOptions): Promise<string> {
    const known = threads.get(conversationId) ?? ask.resumeThreadId;
    if (known !== undefined && threads.has(conversationId)) return known;

    // Resume rather than start: the thread already holds everything that was
    // said, and a fresh one would silently drop it.
    const method = known === undefined ? 'thread/start' : 'thread/resume';
    const params: Record<string, unknown> = {
      ephemeral: false,
      sandbox: 'read-only',
      ...(ask.cwd === undefined ? {} : { cwd: ask.cwd }),
      ...(options.baseInstructions === undefined ? {} : { baseInstructions: options.baseInstructions }),
      ...(known === undefined ? {} : { threadId: known }),
    };
    const started = await rpc.call(method, params) as { thread?: { id?: string }; threadId?: string };
    const id = started?.thread?.id ?? started?.threadId;
    if (typeof id !== 'string') throw new Error('Le fil de conversation n’a pas d’identifiant');
    threads.set(conversationId, id);
    return id;
  }

  async function runTurn(threadId: string, text: string, ask: AskOptions): Promise<AgentAnswer> {
    let answer = '';
    const settled = new Promise<void>((resolve, reject) => {
      const stop = rpc.onNotification((method, params) => {
        if (method === 'item/agentMessage/delta') {
          const piece = (params as { delta?: string } | null)?.delta;
          if (typeof piece === 'string') ask.onDelta?.(piece);
          return;
        }
        if (method === 'item/completed') {
          const item = (params as { item?: { type?: string; text?: string; phase?: string } } | null)?.item;
          // The final answer, not the echo of what the user just typed.
          if (item?.type === 'agentMessage' && typeof item.text === 'string') answer = item.text;
          return;
        }
        if (method === 'turn/completed' || method === 'turn/ended') { stop(); resolve(); return; }
        if (method === 'turn/failed') { stop(); reject(new Error(describeTurnFailure(params))); }
      });
    });

    await rpc.call('turn/start', { threadId, input: [{ type: 'text', text }] });
    await settled;
    return { text: answer, threadId };
  }

  return {
    async ask(conversationId, text, ask = {}) {
      // Serialised per conversation: two turns at once on one thread would
      // interleave their events, and each would collect the other's words.
      const previous = queues.get(conversationId) ?? Promise.resolve();
      const run = previous.catch(() => undefined).then(async () => {
        const threadId = await threadFor(conversationId, ask);
        return runTurn(threadId, text, ask);
      });
      queues.set(conversationId, run);
      return run;
    },
    async account() {
      const read = await rpc.call('account/read', {}) as { account?: unknown };
      return read?.account ?? read;
    },
    async limits() {
      const read = await rpc.call('account/rateLimits/read', {}) as {
        ordinaryUsageAllowed?: boolean;
        rateLimits?: {
          primary?: { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null;
          planType?: string;
          credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: number | null };
        } | null;
      } | null;
      const quota = read?.rateLimits ?? null;
      const primary = quota?.primary ?? null;
      // Asked beside the quota: a percentage without a name does not say whose
      // plan is running out, and a Mac can be signed into more than one.
      const identity = await rpc.call('account/read', {}).then(
        (answer) => (answer as { account?: { email?: string; workspaceName?: string; planType?: string } } | null)?.account ?? null,
        () => null,
      );
      // Only what was actually reported: a missing percentage is unknown, and
      // showing a 0 there would read as "nothing spent".
      return {
        ...(typeof primary?.usedPercent === 'number' ? { usedPercent: primary.usedPercent } : {}),
        ...(typeof primary?.windowDurationMins === 'number' ? { windowMinutes: primary.windowDurationMins } : {}),
        ...(typeof primary?.resetsAt === 'number' ? { resetsAt: primary.resetsAt } : {}),
        ...(typeof quota?.planType === 'string' ? { planType: quota.planType } : {}),
        allowed: read?.ordinaryUsageAllowed !== false,
        ...(quota?.credits === undefined ? {} : { credits: quota.credits }),
        ...(typeof identity?.email === 'string' ? { email: identity.email } : {}),
        ...(typeof identity?.workspaceName === 'string' ? { workspaceName: identity.workspaceName } : {}),
        ...(typeof quota?.planType === 'string' || typeof identity?.planType !== 'string'
          ? {} : { planType: identity.planType }),
      };
    },
    threadOf(conversationId) { return threads.get(conversationId); },
    forget(conversationId) { threads.delete(conversationId); queues.delete(conversationId); },
  };
}

function describeTurnFailure(params: unknown): string {
  const detail = (params as { error?: { message?: string } } | null)?.error?.message;
  return detail ?? 'Le tour a échoué';
}
