import type { CollabTicketSource } from '../../components/modules/collaboration/types';
import type { LinkMetadataService } from '../../shared/tool-actions/services';
import { MetadataFetcher } from '../../tools/link/metadata-fetcher';

/**
 * The `linkMetadata` service of a live handle: the editors' own preview endpoint, asked with the
 * handle's document ticket, so the host checks the agent's access exactly as it checks a person's.
 * @param url - the unfurl endpoint (`<server>/unfurl`)
 * @param tickets - the handle's ticket source
 */
export const linkPreviewService = (url: string, tickets: CollabTicketSource): LinkMetadataService => {
  const fetcher = new MetadataFetcher({
    endpoint: url,
    headers: async () => ({ Authorization: `Bearer ${await tickets()}` }),
  });

  return { fetch: link => fetcher.fetch(link) };
};
