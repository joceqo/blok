/**
 * An inline mention of a person: `<span data-blok-person-id="…">@Name</span>`.
 * The id is the saved value; the text is the name as it was when mentioned.
 * Collaboration carries it as a generic `tag:span` mark, so no server needs to know it.
 */
export const PERSON_MENTION_ATTR = 'data-blok-person-id';

/** Someone the "@" menu can mention. */
export interface MentionPerson {
  id: string;
  name: string;
  email?: string;
}

/** Name or e-mail matches: a word of the name, or the address, starts with the query. */
export const personMatches = (person: MentionPerson, query: string): boolean => {
  const needle = query.trim().toLocaleLowerCase();

  if (needle === '') return true;
  const name = person.name.toLocaleLowerCase();

  return name.startsWith(needle) || name.split(/\s+/).some((word) => word.startsWith(needle)) ||
    (person.email?.toLocaleLowerCase().startsWith(needle) ?? false);
};
