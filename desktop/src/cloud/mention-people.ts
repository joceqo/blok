import type {CloudClient} from './client';

type Member = {id: string; name?: string | null; email: string};
export type MentionPerson = {id: string; name: string; email: string};

/**
 * The people "@" can mention: the workspace's members, read once per workspace.
 * A failed read is not kept, so the next "@" asks again.
 */
export function mentionPeople(client: CloudClient, slug: string): () => Promise<MentionPerson[]> {
  let people: Promise<MentionPerson[]> | undefined;
  return () => {
    people ??= client.request<{members: Member[]}>('/api/workspaces/' + encodeURIComponent(slug) + '/members')
      .then(({members}) => members.map(member => ({id: member.id, name: member.name || member.email, email: member.email})))
      .catch((error: unknown) => {
        people = undefined;
        throw error;
      });
    return people;
  };
}
