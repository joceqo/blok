export const maxPageTags = 50;
export const maxPageTagLength = 64;

export function pageTagName(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const name = value.trim().normalize('NFC');
  if (name && [...name].length <= maxPageTagLength && !/[\p{Cc}\p{Cs}]/u.test(name)) return name;
}

export function pageTagKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

export function validPageTags(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > maxPageTags) return false;
  const keys = new Set<string>();
  for (const tag of value) {
    const name = pageTagName(tag);
    if (!name || name !== tag || keys.has(pageTagKey(name))) return false;
    keys.add(pageTagKey(name));
  }
  return true;
}

export function readPageTags(value: unknown): string[] {
  return validPageTags(value) ? value : [];
}

export interface PageTagChanges {
  add: readonly string[];
  remove: readonly string[];
}

export function parsePageTagChanges(add: unknown, remove: unknown): PageTagChanges | undefined {
  function names(value: unknown): string[] | undefined {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > maxPageTags) return;
    const result = new Map<string, string>();
    for (const tag of value) {
      const name = pageTagName(tag);
      if (!name) return;
      const key = pageTagKey(name);
      if (!result.has(key)) result.set(key, name);
    }
    return [...result.values()];
  }

  const additions = names(add), removals = names(remove);
  if (!additions || !removals || additions.length + removals.length === 0) return;
  const removed = new Set(removals.map(pageTagKey));
  if (additions.some(name => removed.has(pageTagKey(name)))) return;
  return {add: additions, remove: removals};
}

export function changePageTags(tags: readonly string[], changes: PageTagChanges): string[] {
  const removed = new Set(changes.remove.map(pageTagKey));
  const result = new Map(tags.map(tag => [pageTagKey(tag), tag]));
  for (const key of removed) result.delete(key);
  for (const tag of changes.add) {
    const key = pageTagKey(tag);
    if (!result.has(key)) result.set(key, tag);
  }
  return [...result.values()];
}
