import type { ToolConstructable, ToolSettings } from '../../../types';
import { mayRun, type ExtensionHost } from '../../../src/shared/extensions/trust';

/**
 * What a workspace's extensions contribute, gathered at mount time.
 *
 * Not at runtime, on purpose. `tools` is declared mount-only by contract
 * (`BlokMountOptions`: "Changing one of these through the config requires
 * recreating the editor"), and the editor is destroyed and rebuilt on every
 * page open anyway. So an extension takes effect on the next page — which is
 * a click away — instead of fighting a law for the convenience of not
 * navigating.
 */
export interface ExtensionEntry {
  id: string;
  name: string;
  revision: string;
  manifest: Record<string, unknown>;
}

/** What an extension's module hands back when it is mounted. */
export interface ExtensionContribution {
  tools?: Record<string, ToolConstructable | ToolSettings>;
}

export interface ExtensionEndpoint {
  list(): Promise<ExtensionEntry[]>;
  /** Imports the module the server pins for this extension. Never evaluates a string. */
  load(id: string): Promise<{ default: (...args: never[]) => ExtensionContribution }>;
}

export interface LoadedExtensions {
  tools: Record<string, ToolConstructable | ToolSettings>;
  /** Installed, but refused by the trust gate — not an error, a decision. */
  refused: ExtensionEntry[];
  /** Installed and allowed, but it threw. Reported, never fatal. */
  failures: { id: string; name: string; reason: string }[];
}

const empty = (): LoadedExtensions => ({ tools: {}, refused: [], failures: [] });

/**
 * Loads every installed extension, and never lets one of them close the door.
 *
 * A workspace that cannot be reached, an extension that throws on import, one
 * that throws halfway through describing itself — all of them leave the editor
 * mounting normally. The agent service taught this: it died for want of a CLI
 * and took the whole stack with it, and the window said the space could not be
 * opened about a feature the space does not need.
 * @param endpoint - where the list and the modules come from
 * @param host - where Blok is running, for the trust gate
 */
export async function loadExtensions(endpoint: ExtensionEndpoint, host: ExtensionHost): Promise<LoadedExtensions> {
  const loaded = empty();
  const installed = await endpoint.list().catch(() => null);

  if (!installed) return loaded;

  for (const entry of installed) {
    if (!mayRun('code', host)) { loaded.refused.push(entry); continue; }
    try {
      const module = await endpoint.load(entry.id);
      // Read everything the contribution offers BEFORE publishing any of it.
      // Spreading touches every own property, so a surface that throws while
      // describing itself fails the whole extension rather than leaving half
      // of one installed — which the reader cannot tell apart from a whole
      // one. bb's rule: a mount that throws publishes none of its surfaces.
      // It also means a surface added later takes part without being named.
      const contribution: ExtensionContribution = { ...module.default() };
      const tools = { ...contribution.tools };

      Object.assign(loaded.tools, tools);
    } catch (error) {
      loaded.failures.push({
        id: entry.id,
        name: entry.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return loaded;
}
