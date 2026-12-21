import type {CloudClient} from './client';

export type MentionPerson = {id: string; name: string; email: string};

/**
 * The people "@" can mention: those who can read the open page, so every
 * mention reaches its person. The "@" menu asks once each time it opens,
 * so a page shared a moment ago already lists its new reader.
 */
export function mentionPeople(client: CloudClient, slug: string, currentPage: () => string): () => Promise<MentionPerson[]> {
  return async () => {
    const page = currentPage();
    if (!page) return [];
    const {people} = await client.request<{people: MentionPerson[]}>(
      '/api/workspaces/' + encodeURIComponent(slug) + '/pages/' + encodeURIComponent(page) + '/mentionable');
    return people;
  };
}
