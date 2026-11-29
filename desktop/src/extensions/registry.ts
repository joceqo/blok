import type { ToolConstructable, ToolSettings } from '../../../types';
import type { HostService } from '../../../types/tools/tool-description';
import type { OperationName } from '../../../src/components/constants/operations';
import type { SlotName } from '../../../src/components/constants/slots';
import { createHooks, type Hook, type HookRegistry } from '../../../src/shared/extensions/hooks';
import { createServices, type ServiceRegistry } from '../../../src/shared/extensions/services';
import { createSlots, type SlotEntry } from '../../../src/shared/extensions/slots';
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
  /** Entries to paint, by slot. An unknown slot fails the extension. */
  slots?: Partial<Record<SlotName, SlotEntry[]>>;
  /** Host jobs to take over. Exactly one holder each; the last one wins. */
  services?: Partial<Record<HostService, unknown>>;
  /** Acts of the core to watch, rewrite, refuse or answer in place of. */
  hooks?: Partial<Record<OperationName, Hook>>;
}

export interface ExtensionEndpoint {
  list(): Promise<ExtensionEntry[]>;
  /** Imports the module the server pins for this extension. Never evaluates a string. */
  load(id: string): Promise<{ default: (...args: never[]) => ExtensionContribution }>;
}

export interface LoadedExtensions {
  tools: Record<string, ToolConstructable | ToolSettings>;
  slots: Partial<Record<SlotName, SlotEntry[]>>;
  services: ServiceRegistry;
  hooks: HookRegistry;
  /** Installed, but refused by the trust gate — not an error, a decision. */
  refused: ExtensionEntry[];
  /** Installed and allowed, but it threw. Reported, never fatal. */
  failures: { id: string; name: string; reason: string }[];
}

const empty = (): LoadedExtensions => ({ tools: {}, slots: {}, services: createServices(), hooks: createHooks(), refused: [], failures: [] });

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
      // Staged through a throwaway registry so an unknown slot name throws
      // here, before anything of this extension reaches the editor.
      const staged = createSlots();
      const stagedHooks = createHooks();

      for (const [slot, items] of Object.entries(contribution.slots ?? {})) {
        for (const item of items ?? []) staged.add(slot as SlotName, item);
      }
      for (const [operation, hook] of Object.entries(contribution.hooks ?? {})) {
        stagedHooks.on(operation as OperationName, hook as Hook);
      }

      Object.assign(loaded.tools, tools);
      for (const [slot, items] of Object.entries(contribution.slots ?? {})) {
        const name = slot as SlotName;

        loaded.slots[name] = [...(loaded.slots[name] ?? []), ...(items ?? [])];
      }
      for (const [service, implementation] of Object.entries(contribution.services ?? {})) {
        loaded.services.provide(service as HostService, implementation, entry.id);
      }
      for (const [operation, hook] of Object.entries(contribution.hooks ?? {})) {
        loaded.hooks.on(operation as OperationName, hook as Hook);
      }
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

/**
 * Paints a slot's entries into a host element, and hands back their removal.
 *
 * An entry that refuses to render costs only itself: its neighbours are
 * painted anyway, because a slot is a list of independent contributions and
 * one bad entry must not blank the row. Removal takes back exactly the nodes
 * this call added — never the surface they were painted into, which belongs
 * to the shell.
 * @param host - the element to append into
 * @param entries - what to paint, in order
 */
export function paintSlot(host: HTMLElement, entries: readonly SlotEntry[]): () => void {
  const painted: HTMLElement[] = [];

  for (const entry of entries) {
    try {
      const node = entry.render();

      host.append(node);
      painted.push(node);
    } catch (error) {
      console.warn(`[extension] l'entrée « ${entry.id} » n'a rien pu dessiner —`, error);
    }
  }

  let removed = false;

  return () => {
    if (removed) return;
    removed = true;
    for (const node of painted) node.remove();
  };
}
