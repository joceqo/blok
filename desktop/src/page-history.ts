import {shellText, shellLocale} from './shell-i18n';
import { openModalDialog } from '@blok/modal-dialog';
import { historyChangeDetails } from './history-change-details';
import { IconCross20 } from '../../src/components/icons';
import { blocksToHtml } from '@bloklabs/core/view';
import './page-history.css';

interface ActorKind {
  id: string;
  kind: 'person' | 'agent';
  onBehalfOf?: string;
}
interface Version {
  lineage: string;
  sequence: number;
  savedAt: number | null;
  /** Who wrote during this version. The server has always sent these. */
  actors?: string[];
  /** Present when one of them is not a person: an agent, and for whom. */
  actorKinds?: ActorKind[];
}
interface Preview {
  expectRevision: string;
  fits: boolean;
  guards: Array<{ kind: string; blockId: string }>;
}
interface HistoryOptions {
  base: string;
  title: string;
  ticket: () => Promise<string>;
  editable: () => boolean;
  flush: () => Promise<void>;
}

const guardLabels: Record<string, string> = {
  unlock: 'Déverrouiller la base de données',
  lockedReshape: 'Modifier une base de données verrouillée',
  share: 'Modifier le partage de la vue',
};

const startOfDay = (ms: number): number => {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

/**
 * The heading a version is filed under. Near days are named rather than dated:
 * "hier" is read at a glance, "28/11/2026" has to be worked out.
 */
const dayOf = (version: Version): string => {
  if (version.savedAt === null) return shellText("Version initiale");
  const days = Math.round((startOfDay(Date.now()) - startOfDay(version.savedAt)) / 86_400_000);
  if (days <= 0) return shellText("Aujourd’hui");
  if (days === 1) return shellText("Hier");
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(shellLocale(), options).format(version.savedAt ?? 0);
  return days < 7 ? format({ weekday: 'long' }) : format({ day: 'numeric', month: 'long' });
};

/**
 * Who a version is credited to. An agent is named by the person it acted for,
 * so a row reads "bob · agent" rather than "agent:bob:cursor" — the identifier
 * answers a question nobody asked.
 */
const actorsOf = (version: Version): string[] => {
  const kinds = new Map((version.actorKinds ?? []).map((kind) => [kind.id, kind]));
  const seen = new Set<string>();
  const named: string[] = [];
  for (const actor of version.actors ?? []) {
    if (!actor) continue;
    const kind = kinds.get(actor);
    const name = kind?.kind === 'agent'
      ? (kind.onBehalfOf || actor) + ' · ' + shellText("agent")
      : actor;
    if (seen.has(name)) continue;
    seen.add(name);
    named.push(name);
  }
  return named;
};

const pathOf = (version: Version): string =>
  '/' + encodeURIComponent(version.lineage) + '/' + version.sequence;

export function openPageHistory(options: HistoryOptions): () => void {
  const overlay = document.createElement('div');
  overlay.setAttribute('data-desktop-settings-overlay', '');
  const surface = document.createElement('section');
  surface.setAttribute('data-navigation-dialog', '');
  surface.setAttribute('data-desktop-history', '');
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.setAttribute('data-navigation-close', '');
  closeButton.setAttribute('aria-label', shellText("Fermer"));
  closeButton.innerHTML = IconCross20;
  const heading = document.createElement('h2');
  heading.setAttribute('data-navigation-heading', '');
  heading.textContent = 'Historique de ' + options.title;
  const versions = document.createElement('nav');
  versions.setAttribute('aria-label', shellText("Version à consulter"));
  versions.setAttribute('data-history-versions', '');
  const preview = document.createElement('article');
  preview.setAttribute('aria-label', shellText("Aperçu de la version"));
  preview.setAttribute('data-history-preview', '');
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.setAttribute('data-history-actions', '');
  const changes = document.createElement('div');
  const points: Version[] = [];
  /** Each version's own row, so marking the one being read moves one attribute. */
  const rows = new Map<string, HTMLButtonElement>();
  let reading = '';
  const body = document.createElement('div');
  body.setAttribute('data-history-body', '');
  const reader = document.createElement('div');
  reader.setAttribute('data-history-reader', '');
  reader.append(preview, changes);
  const aside = document.createElement('aside');
  aside.setAttribute('data-history-aside', '');
  const asideTitle = document.createElement('p');
  asideTitle.setAttribute('data-history-aside-title', '');
  asideTitle.textContent = shellText("Versions");
  aside.append(asideTitle, versions, actions);
  body.append(reader, aside);
  surface.append(closeButton, heading, body, notice);
  overlay.append(surface);
  const abort = new AbortController();
  let turn = 0;
  /** Which version is on screen. Neutral ink and a soft fill, never a blue one. */
  const read = (path: string): void => {
    rows.get(reading)?.removeAttribute('aria-current');
    reading = path;
    rows.get(path)?.setAttribute('aria-current', 'true');
  };
  const modal = openModalDialog({
    content: overlay,
    surface,
    label: heading.textContent,
    initialFocus: () => closeButton,
    onDismiss: () => modal.close(),
    onClose: () => {
      turn++;
      abort.abort();
    },
  });
  closeButton.onclick = () => modal.close();
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await options.ticket();
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const res = await fetch(options.base + path, {
      ...init,
      headers,
      signal: abort.signal,
      credentials: 'omit',
    });
    if (!res.ok) {
      const message =
        res.status === 412
          ? 'La page a changé. Ouvrez à nouveau la version avant de la restaurer.'
          : res.status === 403
            ? 'Vous n’avez plus accès à cette action.'
            : 'L’historique est indisponible.';
      throw new Error(message);
    }
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  }
  function error(problem: unknown, id: number) {
    if (!abort.signal.aborted && turn === id)
      notice.textContent = problem instanceof Error ? problem.message : shellText("Impossible de charger cette version.");
  }
  async function selectVersion() {
    const id = ++turn;
    preview.replaceChildren();
    changes.replaceChildren();
    actions.replaceChildren();
    notice.textContent = shellText("Chargement…");
    const path = reading;
    try {
      const content = await request<Parameters<typeof blocksToHtml>[0]>(path);
      if (turn !== id || abort.signal.aborted) return;
      // The shared read-only renderer sanitizes block HTML and links.
      preview.innerHTML = blocksToHtml(content);
      const index = points.findIndex(point => pathOf(point) === reading);
      const selected = points[index];
      const older = points[index + 1];
      if (selected && selected.sequence > 0) {
        changes.append(historyChangeDetails(request, selected.lineage, selected.sequence,
          older?.lineage === selected.lineage ? older.sequence : 0));
      }
      notice.textContent = '';
      if (!options.editable() || index <= 0) return;
      const planned = await request<Preview>(path + '/restore/preview', { method: 'POST' });
      if (turn !== id || abort.signal.aborted || !options.editable()) return;
      if (!planned.fits) {
        notice.textContent = shellText("Cette version est trop volumineuse pour être restaurée.");
        return;
      }
      const approvals = new Map<string, HTMLInputElement>();
      for (const { kind, blockId } of planned.guards) {
        const check = document.createElement('input');
        check.type = 'checkbox';
        const label = document.createElement('label');
        label.append(check, ' ' + (guardLabels[kind] ?? kind) + ' · ' + blockId);
        actions.append(label);
        approvals.set(kind + ':' + blockId, check);
      }
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.textContent = shellText("Restaurer cette version");
      actions.append(restore);
      const key = crypto.randomUUID();
      restore.onclick = async () => {
        if (!options.editable() || turn !== id) return;
        if ([...approvals.values()].some((check) => !check.checked)) {
          notice.textContent = shellText("Confirmez les changements indiqués.");
          return;
        }
        restore.disabled = true;
        try {
          await options.flush();
          if (abort.signal.aborted || turn !== id || !options.editable()) return;
          await request(path + '/restore', {
            method: 'POST',
            headers: {
              'Blok-Idempotency-Key': key,
              'If-Match': '"' + planned.expectRevision + '"',
              'X-Blok-Restore-Confirm': planned.guards.map((g) => g.kind).join(','),
            },
          });
          if (turn === id) modal.close();
        } catch (problem) {
          error(problem, id);
          restore.disabled = false;
        }
      };
    } catch (problem) {
      error(problem, id);
    }
  }
  notice.textContent = shellText("Chargement…");
  void (async () => {
    try {
      await options.flush();
      const list = await request<{ versions: Version[] }>('');
      if (abort.signal.aborted) return;
      points.push(...list.versions);
      let group: HTMLElement | undefined;
      let heading = '';
      for (const [index, version] of list.versions.entries()) {
        const day = dayOf(version);
        if (!group || day !== heading) {
          heading = day;
          group = document.createElement('section');
          group.setAttribute('data-history-group', '');
          const title = document.createElement('h3');
          title.setAttribute('data-history-day', '');
          title.textContent = day;
          group.append(title);
          versions.append(group);
        }
        const row = document.createElement('button');
        row.type = 'button';
        row.setAttribute('data-history-version', '');
        const when = document.createElement('span');
        when.setAttribute('data-history-when', '');
        // The day heading already carries the date, so the row shows the hour
        // alone and a column of times stays scannable.
        when.textContent = version.savedAt === null
          ? shellText("Version initiale")
          : new Intl.DateTimeFormat(shellLocale(), { hour: '2-digit', minute: '2-digit', hour12: false })
              .format(version.savedAt);
        row.append(when);
        const named = actorsOf(version);
        if (named.length) {
          const who = document.createElement('span');
          who.setAttribute('data-history-actors', '');
          who.textContent = named.join(', ');
          who.title = named.join(', ');
          row.append(who);
        }
        if (index === 0) {
          const current = document.createElement('span');
          current.setAttribute('data-history-current', '');
          current.textContent = shellText("Version actuelle");
          row.append(current);
        }
        const path = pathOf(version);
        rows.set(path, row);
        row.onclick = () => {
          if (reading === path) return;
          read(path);
          void selectVersion();
        };
        group.append(row);
      }
      const first = list.versions[0];
      if (first) {
        read(pathOf(first));
        await selectVersion();
      } else notice.textContent = shellText("Aucune version enregistrée.");
    } catch (problem) {
      error(problem, turn);
    }
  })();
  return () => modal.close();
}
