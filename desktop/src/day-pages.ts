import { shellLocale, shellText } from './shell-i18n';
import { createNavigationDialog } from './navigation-modal';

/** Pourquoi une page appartient à un jour (route `/days` du serveur). */
export type DayReason = 'created' | 'edited' | 'dated' | 'mentioned' | 'row';

export interface DayEntry {
  id: string;
  title: string;
  icon?: string;
  reasons: DayReason[];
  /** La ligne de base datée ce jour-là (une ligne du Journal). */
  rowId?: string;
  /** Le bloc qui mentionne ce jour avec un @date. */
  blockId?: string;
}

type Request = (method: 'GET', path: string) => Promise<unknown>;

// La page du jour d'abord (ligne du Journal, page @date), puis ce qui en parle,
// puis ce qui a seulement été écrit ce jour-là.
const RANK: Record<DayReason, number> = { row: 0, dated: 1, mentioned: 2, created: 3, edited: 4 };
const rank = (entry: DayEntry): number => Math.min(...entry.reasons.map((reason) => RANK[reason]));

export async function loadDayPages(request: Request, day: string, zone: string): Promise<DayEntry[]> {
  const query = new URLSearchParams({ from: day, to: day, tz: zone });
  const answer = await request('GET', '/days?' + query.toString()) as { days?: Record<string, DayEntry[]> } | null;
  const entries = answer?.days?.[day] ?? [];

  return [...entries].sort((a, b) => rank(a) - rank(b));
}

const REASON_LABELS: Record<DayReason, string> = {
  row: 'Journal',
  dated: 'Page du jour',
  mentioned: 'Mentionne ce jour',
  created: 'Créée',
  edited: 'Modifiée',
};

/** La liste des pages d'un jour. Un clic ouvre la page, au bloc ou à la ligne qui cite ce jour. */
export function renderDayPages(entries: DayEntry[], open: (pageId: string, blockId?: string) => void): HTMLElement {
  const list = document.createElement('ul');
  list.setAttribute('data-day-pages', '');
  if (entries.length === 0) {
    const empty = document.createElement('li');
    empty.setAttribute('data-day-pages-empty', '');
    empty.textContent = shellText('Aucune page ce jour-là.');
    list.append(empty);
    return list;
  }
  for (const entry of entries) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const title = document.createElement('span');
    const why = document.createElement('span');
    item.setAttribute('data-day-page', entry.rowId ?? entry.id);
    button.type = 'button';
    title.setAttribute('data-day-page-title', '');
    title.textContent = `${entry.icon && !entry.icon.startsWith('http') ? entry.icon + ' ' : ''}${entry.title || shellText('Sans titre')}`;
    why.setAttribute('data-day-page-reason', '');
    why.textContent = [...entry.reasons].sort((a, b) => RANK[a] - RANK[b]).map((reason) => shellText(REASON_LABELS[reason])).join(' · ');
    button.append(title, why);
    button.addEventListener('click', () => open(entry.id, entry.blockId ?? entry.rowId));
    item.append(button);
    list.append(item);
  }
  return list;
}

/**
 * La fenêtre « Journée » d'un @date : les pages de ce jour, et, s'il n'a pas
 * encore sa page, de quoi la créer.
 */
export function openDayDialog(
  day: string,
  load: (day: string) => Promise<DayEntry[]>,
  open: (pageId: string, blockId?: string) => void,
  create?: (day: string) => void,
): { close: () => void } {
  const [year, month, date] = day.split('-').map(Number);
  const label = new Date(year!, month! - 1, date!).toLocaleDateString(shellLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const dialog = createNavigationDialog(label);
  const heading = document.createElement('h2');
  const body = document.createElement('div');
  heading.textContent = label.charAt(0).toLocaleUpperCase() + label.slice(1);
  body.setAttribute('data-day-dialog', '');
  body.textContent = shellText('Chargement…');
  dialog.surface.append(heading, body);
  dialog.open(dialog.surface);
  const go = (pageId: string, blockId?: string): void => { dialog.close(); open(pageId, blockId); };
  load(day).then((entries) => {
    body.replaceChildren(renderDayPages(entries, go));
    if (create && !entries.some((entry) => entry.reasons.includes('row') || entry.reasons.includes('dated'))) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-day-create', '');
      button.textContent = shellText('Créer la page de ce jour');
      button.addEventListener('click', () => { dialog.close(); create(day); });
      body.append(button);
    }
  }, (error: unknown) => {
    body.textContent = error instanceof Error ? error.message : String(error);
  });
  return { close: dialog.close };
}
