import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

// Only a fixed category, explicitly associated on this Mac with this agent,
// workspace and page. Never use titles, excerpts, tags or page contents.
const categories = {
  work: {title: 'Travail', summary: 'Contexte professionnel et organisation du travail. Demander l’accès si nécessaire.'},
  personal: {title: 'Vie personnelle', summary: 'Repères personnels. Demander l’accès si nécessaire.'},
  health: {title: 'Santé', summary: 'Page privée sur la santé. Demander l’accès si nécessaire.'},
} as const;

export function hintKey(principal: string, workspace: string, id: string): string {
  return createHash('sha256').update(JSON.stringify(['private-hint-v1',principal,workspace,id])).digest('hex');
}

export async function localPageHints(): Promise<Record<string,unknown>> {
  const dir = process.env.DATA_DIRECTORY;
  if (!dir || !process.env.BLOK_DEVICE_SESSION_SECRET) return {};
  try {
    const data: unknown = JSON.parse(await readFile(join(dir,'private-page-hints.json'),'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string,unknown>;
  } catch { /* No local opt-in. */ }
  return {};
}

export function privateListing(page: Record<string,unknown>, category: unknown) {
  const preset = typeof category === 'string' && Object.hasOwn(categories,category)
    ? categories[category as keyof typeof categories] : undefined;
  return {
    id:page.id, parentId:page.parentId, position:page.position, sealed:true, tags:[],
    // The title and icon stay in the clear, as the sidebar shows them; the rest is the page's content.
    title:typeof page.title === 'string' ? page.title : 'Page privée',
    ...(typeof page.icon === 'string' ? {icon:page.icon} : {}),
    ...(preset ? {privateTitle:preset.title,summary:preset.summary,summaryBy:'preset'} : {}),
  };
}
