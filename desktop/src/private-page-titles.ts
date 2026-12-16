/** Le titre qu'avait une page rendue privée avant que les titres restent publics. */
export const LEGACY_PRIVATE_TITLE = 'Page privée';

/**
 * Les pages rendues privées avant ce changement s'appellent encore « Page privée » dans l'index :
 * leur vrai titre est chiffré avec elles. Avec la clé, on le relit et il redevient public.
 * Modifie les pages en place et rend les ids de celles qui ont changé.
 */
export async function publishLegacyTitles(
  pages: { id: string; title: string; sealed?: boolean }[],
  titleOf: (id: string) => Promise<string | null>,
): Promise<string[]> {
  const changed: string[] = [];
  for (const page of pages) {
    if (!page.sealed || page.title !== LEGACY_PRIVATE_TITLE) continue;
    const title = await titleOf(page.id).catch(() => null);
    if (!title || title === page.title) continue;
    page.title = title;
    changed.push(page.id);
  }
  return changed;
}
