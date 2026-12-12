import { shellLocale, shellText } from './shell-i18n';
import { createNavigationDialog } from './navigation-modal';
import { IconFile20, IconPlus20 } from '../../src/components/icons';
import { ScrollThumb } from '../../src/components/utils/scroll-thumb';
import './navigation-dialogs.css';
import './day-pages.css';

/** Pourquoi une page appartient à un jour (route `/days` du serveur). */
export type DayReason = 'created' | 'edited' | 'dated' | 'mentioned' | 'row';

export interface DayEntry {
  id: string;
  title: string;
  icon?: string;
  reasons: DayReason[];
  /** La ligne de base datée ce jour-là (une ligne du Journal). */
  rowId?: string;
  /** Le nom de la base de cette ligne. */
  base?: string;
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
  return [...(answer?.days?.[day] ?? [])].sort((a, b) => rank(a) - rank(b));
}

const REASON_LABELS: Record<Exclude<DayReason, 'row'>, string> = {
  dated: 'Page du jour',
  mentioned: 'Mention',
  created: 'Créée',
  edited: 'Modifiée',
};

/** Au-delà, les pages seulement créées ou modifiées ce jour-là se replient. */
const FOLD_AFTER = 5;

const isOwn = (entry: DayEntry): boolean => entry.reasons.includes('row') || entry.reasons.includes('dated');

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, attribute: string, text?: string): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  element.setAttribute(attribute, '');
  if (text !== undefined) element.textContent = text;
  return element;
};

/** Une icône du dépôt, sans les blancs de sa source : le texte du bouton reste son seul libellé. */
const glyph = (svg: string): string => svg.replace(/>\s+</g, '><').trim();

/** « Samedi 12 décembre », dans la langue de la personne. */
export function dayHeading(day: string, withYear = false): string {
  const [year, month, date] = day.split('-').map(Number);
  const label = new Date(year!, month! - 1, date!).toLocaleDateString(shellLocale(), { weekday: 'long', day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) });
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

/** La raison la plus forte suffit : une page créée ce jour-là a forcément été modifiée ce jour-là. */
function reasonOf(entry: DayEntry): string {
  const reason = [...entry.reasons].sort((a, b) => RANK[a] - RANK[b])[0] ?? 'edited';
  return reason === 'row' ? entry.base || shellText('Base de données') : shellText(REASON_LABELS[reason]);
}

function row(entry: DayEntry, open: (pageId: string, blockId?: string) => void): HTMLLIElement {
  const item = document.createElement('li');
  const button = node('button', 'data-day-page-row');
  const icon = node('span', 'data-day-page-icon');
  item.setAttribute('data-day-page', entry.rowId ?? entry.id);
  button.type = 'button';
  icon.setAttribute('aria-hidden', 'true');
  // Une icône distante n'est pas chargée pour une liste d'une ligne : l'icône de page la remplace.
  if (entry.icon && !entry.icon.startsWith('http')) icon.textContent = entry.icon;
  else icon.innerHTML = glyph(IconFile20);
  button.append(icon, node('span', 'data-day-page-title', entry.title || shellText('Sans titre')), node('span', 'data-day-page-reason', reasonOf(entry)));
  button.addEventListener('click', () => open(entry.id, entry.blockId ?? entry.rowId));
  item.append(button);
  return item;
}

function group(name: 'own' | 'others', label: string | null, rows: HTMLLIElement[]): HTMLElement {
  const section = document.createElement('div');
  const list = document.createElement('ul');
  section.setAttribute('data-day-pages-group', name);
  if (label) section.append(node('p', 'data-day-pages-label', label));
  list.append(...rows);
  if (rows.length) section.append(list);
  return section;
}

/**
 * La liste des pages d'un jour. La page du jour d'abord (ligne datée, page
 * @date), puis ce qui cite le jour, puis ce qui a seulement été écrit ce
 * jour-là. Un clic ouvre la page, au bloc ou à la ligne qui cite ce jour.
 * `create`, s'il est donné, propose la page du jour quand elle manque.
 */
export function renderDayPages(entries: DayEntry[], open: (pageId: string, blockId?: string) => void, create?: () => void): HTMLElement {
  const root = node('div', 'data-day-pages');
  const sorted = [...entries].sort((a, b) => rank(a) - rank(b));
  const own = sorted.filter(isOwn);
  const rest = sorted.filter((entry) => !isOwn(entry));
  const cited = rest.filter((entry) => entry.reasons.includes('mentioned'));
  const written = rest.filter((entry) => !entry.reasons.includes('mentioned'));
  const offer = create && own.length === 0 ? create : undefined;

  if (own.length || offer) {
    const section = group('own', shellText('Journal'), own.map((entry) => row(entry, open)));
    if (offer) {
      const button = node('button', 'data-day-create');
      const icon = node('span', 'data-day-page-icon');
      button.type = 'button';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = glyph(IconPlus20);
      button.append(icon, node('span', 'data-day-page-title', shellText('Créer la page de ce jour')));
      button.addEventListener('click', offer);
      section.append(button);
    }
    root.append(section);
  }
  if (rest.length) {
    const rows = [...cited, ...written].map((entry) => row(entry, open));
    // Une seule page cachée ne vaut pas un bouton : elle prend la même place que lui.
    const folded = written.length > FOLD_AFTER + 1 ? rows.slice(cited.length + FOLD_AFTER) : [];
    const section = group('others', own.length || offer ? shellText('Aussi ce jour-là') : null, rows);
    if (folded.length) {
      const more = node('button', 'data-day-pages-more', shellText('Afficher les {v0} autres', { v0: folded.length }));
      more.type = 'button';
      more.setAttribute('aria-expanded', 'false');
      for (const item of folded) item.hidden = true;
      more.addEventListener('click', () => {
        for (const item of folded) item.hidden = false;
        more.remove();
        folded[0]?.querySelector('button')?.focus();
      });
      section.append(more);
    }
    root.append(section);
  } else if (own.length === 0) {
    root.append(node('p', 'data-day-pages-empty', shellText('Aucune page ce jour-là.')));
  }
  return root;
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
  const label = dayHeading(day, true);
  const dialog = createNavigationDialog(label);
  const heading = node('h2', 'data-navigation-heading', label);
  const body = node('div', 'data-day-dialog');
  dialog.surface.setAttribute('data-day-dialog-surface', '');
  body.append(node('p', 'data-day-pages-loading', shellText('Chargement…')));
  dialog.surface.append(heading, body);
  // The list scrolls inside a rounded card: Blok's thumb stops short of the corners.
  const thumb = new ScrollThumb({ host: dialog.surface, scroller: body });
  dialog.open(dialog.surface, () => thumb.destroy());
  const go = (pageId: string, blockId?: string): void => { dialog.close(); open(pageId, blockId); };
  load(day).then((entries) => {
    body.replaceChildren(renderDayPages(entries, go, create && (() => { dialog.close(); create(day); })));
  }, (error: unknown) => {
    body.replaceChildren(node('p', 'data-day-pages-empty', error instanceof Error ? error.message : String(error)));
  });
  return { close: dialog.close };
}
