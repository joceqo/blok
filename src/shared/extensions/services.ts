import type { HostService } from '../../../types/tools/tool-description';

/**
 * Who answers for each host service.
 *
 * This is bb's `service` primitive, and Blok already had half of it: tools
 * declare what they `require` and `use` from the host (`HostService`), but
 * nothing could step in and PROVIDE one. A slot holds many entries; a service
 * holds exactly one, so providing it is taking a job over, not adding to a
 * list.
 *
 * The last provider wins, and the registry remembers who it is. Without that,
 * an editor behaving oddly because an extension quietly took over uploading
 * is a mystery with nowhere to look.
 */
const DECLARED: readonly HostService[] = ['uploader', 'linkMetadata', 'pageBackend', 'host', 'versionHistory'];

export interface ServiceRegistry {
  provide(name: HostService, implementation: unknown, by?: string): void;
  use(name: HostService): unknown;
  /** Which extension provided the implementation in force, if one did. */
  heldBy(name: HostService): string | undefined;
}

export function createServices(): ServiceRegistry {
  const held = new Map<HostService, { implementation: unknown; by?: string }>();

  return {
    provide(name, implementation, by) {
      if (!DECLARED.includes(name)) {
        throw new Error(`Unknown host service "${name}". It must be one of: ${DECLARED.join(', ')}.`);
      }
      held.set(name, { implementation, by });
    },
    use: (name) => held.get(name)?.implementation,
    heldBy: (name) => held.get(name)?.by,
  };
}
