import {shellText, shellLocale} from '../shell-i18n';
import {PAGE_LEVELS} from '../access-vocabulary';
import {notifyCalendarChanged} from '../calendar-store';
import {readTimeZone} from '../display-preferences';
import {Fragment, createRef, useId, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {IconCheck20, IconInbox20, IconMail20, IconPeople20, IconUndo20} from '../../../src/components/icons';
import {NotificationHeader, type InboxFilter} from './notification-header';
import {fetchNotifications, readAllNotifications, setNotificationRead, setNotificationArchived, type NotificationListOptions, type WorkspaceNotification} from './notifications-api';
import './notifications.css';

export {fetchNotifications, type NotificationListOptions, type WorkspaceNotification} from './notifications-api';

const dates = new Intl.DateTimeFormat(shellLocale(), {dateStyle:'medium', timeStyle:'short'});

function Icon({svg}: {svg: string}) {
  return <span aria-hidden="true" dangerouslySetInnerHTML={{__html:svg.trim().replace(/>\s+</g, '><')}}/>;
}

const shortDay = new Intl.DateTimeFormat(shellLocale(), {day:'numeric', month:'short'});
const shortDate = new Intl.DateTimeFormat(shellLocale(), {dateStyle:'short'});
const clockTime = new Intl.DateTimeFormat(shellLocale(), {hour:'2-digit', minute:'2-digit'});

function dayNumber(date: Date) {
  // Local calendar days have unequal duration at daylight-saving transitions.
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

function dateGroup(age: number) {
  if (age <= 0) return shellText("Aujourd’hui");
  if (age === 1) return shellText("Hier");
  if (age < 7) return shellText("Ces 7 derniers jours");
  return shellText("Plus ancien");
}

function WorkspaceTarget({name}: {name: string}) {
  return <strong data-inbox-target=""><Icon svg={IconPeople20}/>{name}</strong>;
}

function Description({item}: {item: WorkspaceNotification}) {
  if (item.type === 'calendar_proposal') {
    return <><strong>{item.actorName}</strong> {shellText('propose un autre créneau pour')} <strong>{item.eventTitle}</strong>.</>;
  }
  if (item.type === 'calendar_proposal_accepted' || item.type === 'calendar_proposal_declined') {
    return <>{item.type === 'calendar_proposal_accepted' ? shellText('Votre proposition a été acceptée pour') : shellText('Votre proposition a été refusée pour')} <strong>{item.eventTitle}</strong>.</>;
  }
  if (item.type === 'calendar_invitation') {
    return <><strong>{item.actorName || shellText("Un membre")}</strong> {shellText("vous invite à")} <strong>{item.eventTitle}</strong>.</>;
  }
  if (item.type === 'comment_mention' || item.type === 'comment_reply') {
    return <>{item.type === 'comment_mention' ? shellText("Vous avez été mentionné·e dans un commentaire") : shellText("Votre commentaire a reçu une réponse")} {shellText("sur")} <strong>{item.pageTitle || shellText("une page")}</strong>.</>;
  }
  if (item.type === 'page_mention') {
    return <>{shellText("Vous avez été mentionné·e dans")} {item.pageTitle
      ? <strong>{shellText("« {title} »", {title: item.pageTitle})}</strong> : shellText("une page")}.</>;
  }
  if (item.type === 'page_shared') {
    // Sans titre lisible (page scellée, page sans nom), la ligne reste générique.
    return <><strong>{item.actorName || shellText("Un membre")}</strong> {shellText("a partagé")} {item.pageTitle
      ? <strong>{shellText("« {title} »", {title: item.pageTitle})}</strong> : shellText("une page")} {shellText("avec vous")}
      {item.shareLevel && <> · {PAGE_LEVELS[item.shareLevel]}</>}</>;
  }
  const target = item.workspaceName && <WorkspaceTarget name={item.workspaceName}/>;
  if (item.type === 'join_requested') {
    return <><strong>{item.actorName || shellText("Un utilisateur")}</strong> {shellText("demande à rejoindre")} {target || shellText('cet espace')}.</>;
  }
  return <>{shellText("Votre demande d’accès")}{target && <> {shellText("à")} {target}</>}</>;
}

function Decision({item}: {item: WorkspaceNotification}) {
  if (item.type === 'calendar_proposal' && item.proposedStart && item.eventStart) {
    const format = new Intl.DateTimeFormat(shellLocale(), item.eventAllDay ? {dateStyle:'medium',timeZone:'UTC'} :
      {dateStyle:'medium',timeStyle:'short',timeZone:readTimeZone()});
    return <p data-inbox-decision="">{shellText('Créneau actuel · {date}', {date:format.format(new Date(item.eventStart))})}<br/>
      {shellText('Créneau proposé · {date}', {date:format.format(new Date(item.proposedStart))})}</p>;
  }
  if (item.type === 'calendar_proposal_accepted' || item.type === 'calendar_proposal_declined') return null;
  if (item.type === 'calendar_invitation') {
    if (!item.eventStart) return null;
    const date = new Date(item.eventStart);
    return <p data-inbox-decision=""><time dateTime={item.eventStart}>{item.eventAllDay
      ? date.toLocaleDateString(shellLocale(), {dateStyle:'long', timeZone:'UTC'}) : dates.format(date)}</time></p>;
  }
  if (item.pageId) return null;
  const decision = item.decision;
  if (item.type === 'join_requested' && !decision) {
    return item.requestPending ? <p data-inbox-decision="">{shellText("En attente de décision")}</p> : null;
  }
  const approved = decision ? decision.status === 'approved' : item.type === 'join_approved';
  const actor = decision ? (decision.isMe ? shellText('vous') : decision.actorName) : item.actorName;
  const at = decision?.at ?? item.createdAt;
  return <p data-inbox-decision="">{approved ? shellText("Approuvée") : shellText("Refusée")}{actor && <> {shellText("par")} {actor}</>} {shellText("le")} <time dateTime={at}>{dates.format(new Date(at))}</time></p>;
}

type RowAction = 'read' | 'archive' | 'accept' | 'decline';
type RowActions = {
  onAction: (item: WorkspaceNotification, action: RowAction, row: HTMLLIElement) => Promise<void>;
  onManage?: () => void;
  onOpenPage?: (id: string) => void;
};

function NotificationRow({item, today, onAction, onManage, onOpenPage}: RowActions & {
  item: WorkspaceNotification;
  today: Date;
}) {
  const row = useRef<HTMLLIElement>(null);
  const titleId = useId();
  const [saving, setSaving] = useState(false);
  async function apply(action: RowAction) {
    if (!row.current || saving) return;
    setSaving(true);
    try { await onAction(item, action, row.current); } finally { setSaving(false); }
  }
  const created = new Date(item.createdAt);
  const format = dayNumber(created) === dayNumber(today) ? clockTime :
    created.getFullYear() === today.getFullYear() ? shortDay : shortDate;
  const initial = Array.from(item.actorName.trim())[0]?.toLocaleUpperCase(shellLocale());
  const canManage = item.type === 'join_requested' && !item.decision && item.requestPending !== false && onManage;
  const readLabel = item.readAt ? shellText("Marquer comme non lue") : shellText("Marquer comme lue");
  const archiveLabel = item.archivedAt ? shellText("Restaurer la notification") : shellText("Archiver la notification");
  return <li ref={row} data-inbox-row="" data-unread={item.readAt ? undefined : ''}>
    <span data-inbox-avatar="" aria-hidden="true">{initial || <Icon svg={IconPeople20}/>}</span>
    <p id={titleId} data-inbox-description=""><Description item={item}/></p>
    <time data-inbox-date="" dateTime={item.createdAt} title={dates.format(created)} aria-label={dates.format(created)}>{format.format(created)}</time>
    {item.requestMessage && <blockquote data-inbox-message="">{item.requestMessage}</blockquote>}
    <Decision item={item}/>
    {item.type === 'calendar_proposal' && <div data-inbox-proposal-actions="">
      <button type="button" disabled={saving} onClick={()=>void apply('accept')}>{shellText('Accepter le créneau')}</button>
      <button type="button" disabled={saving} onClick={()=>void apply('decline')}>{shellText('Refuser')}</button>
    </div>}
    {item.pageId && onOpenPage && <button type="button" data-inbox-open-request="" aria-describedby={titleId} onClick={() => onOpenPage(item.pageId!)}><span data-inbox-read-label="">{shellText("Ouvrir la page")}</span></button>}
    {canManage && <button type="button" data-inbox-open-request="" onClick={onManage} aria-describedby={titleId}><span data-inbox-read-label="">{shellText("Voir les demandes")}</span></button>}
    <div data-inbox-row-actions="" role="group" aria-describedby={titleId} aria-label={shellText("Actions de la notification")}>
      <button type="button" data-inbox-read="" aria-disabled={saving} title={readLabel} onClick={() => void apply('read')}>
        <Icon svg={item.readAt ? IconMail20 : IconCheck20}/><span data-inbox-read-label="">{readLabel}</span>
      </button>
      <button type="button" data-inbox-archive="" aria-disabled={saving} title={archiveLabel} onClick={() => void apply('archive')}>
        <Icon svg={item.archivedAt ? IconUndo20 : IconInbox20}/><span data-inbox-read-label="">{archiveLabel}</span>
      </button>
    </div>
  </li>;
}

function NotificationFeed({items, onAction, onManage, onOpenPage}: RowActions & {items: WorkspaceNotification[]}) {
  const today = new Date();
  const groups = new Map<string, WorkspaceNotification[]>();
  // The API prioritizes unread entries. The feed groups all entries by their occurrence.
  const chronological = [...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  for (const item of chronological) {
    const label = dateGroup(dayNumber(today) - dayNumber(new Date(item.createdAt)));
    const group = groups.get(label);
    if (group) group.push(item);
    else groups.set(label, [item]);
  }
  return <section data-inbox-feed="" aria-label={shellText("Notifications de l’espace")}>
    {Array.from(groups, ([label, entries]) => <Fragment key={label}>
      <h3 data-inbox-period="">{label}</h3>
      <ul aria-label={label}>
        {entries.map(item => <NotificationRow key={item.id} item={item} today={today} onAction={onAction} onManage={onManage} onOpenPage={onOpenPage}/>)}
      </ul>
    </Fragment>)}
  </section>;
}

interface ListHandle {refresh(): Promise<void>}
function NotificationList({options, handle, attachActions}: {
  options: NotificationListOptions;
  handle: Ref<ListHandle>;
  attachActions: (slot: HTMLSpanElement | null) => void;
}) {
  const [items,setItems] = useState<WorkspaceNotification[] | null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [unreadCount,setUnreadCount] = useState(0);
  const [markingAll,setMarkingAll] = useState(false);
  const archived = filter === 'archived';
  const visibleItems = filter === 'unread' ? items?.filter(item => !item.readAt) : items;
  const filterButton = useRef<HTMLButtonElement>(null);
  const focusAfterRemoval = useRef<HTMLLIElement | null>(null);
  const controller = useRef<AbortController | null>(null);
  const revision = useRef(0);
  const fetching = useRef(false);

  const load = useCallback(async (quiet = false) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || (quiet && fetching.current)) return;
    const current = ++revision.current;
    fetching.current = true;
    if (!quiet) { setLoading(true); setError(''); }
    try {
      const result = await fetchNotifications(options, signal, archived);
      if (signal.aborted || current !== revision.current) return;
      options.onUnreadCount?.(result.unreadCount);
      if (!archived) options.onInboxItems?.(result.notifications);
      setUnreadCount(result.unreadCount);
      setItems(result.notifications);
      setError('');
    } catch {
      if (!quiet && !signal.aborted && current === revision.current) {
        setItems(null);
        setError(shellText("Impossible de charger les notifications. Réessayez."));
      }
    } finally {
      if (!signal.aborted && current === revision.current) { fetching.current = false; setLoading(false); }
    }
  }, [options, archived]);

  useLayoutEffect(() => {
    const life = new AbortController();
    controller.current = life;
    focusAfterRemoval.current = null;
    setItems(null);
    setMarkingAll(false);
    void load();
    return () => {life.abort();};
  }, [load]);
  useImperativeHandle(handle, () => ({refresh: () => load(true)}), [load]);
  useLayoutEffect(() => {
    const row = focusAfterRemoval.current;
    if (loading || !row) return;
    focusAfterRemoval.current = null;
    if (row.contains(document.activeElement) || document.activeElement === document.body) {
      filterButton.current?.focus();
    }
  }, [items, loading, error]);

  async function onAction(item: WorkspaceNotification, action: RowAction, row: HTMLLIElement) {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted) return;
    setError('');
    try {
      if (action === 'accept' || action === 'decline') {
        if (!item.proposalEventId) return;
        const path = '/api/workspaces/' + encodeURIComponent(options.slug) + '/calendar/' + encodeURIComponent(item.proposalEventId);
        await options.client.request(path + '/proposals/' + encodeURIComponent(item.id), {method:'POST',signal,body:JSON.stringify({decision:action})});
        notifyCalendarChanged();
      } else if (action === 'archive') await setNotificationArchived(options, item.id, !item.archivedAt, signal);
      else await setNotificationRead(options, item.id, !item.readAt, signal);
      if (signal.aborted) return;
      if (row.contains(document.activeElement) && (action === 'archive' || filter === 'unread')) {
        focusAfterRemoval.current = row;
      }
      await load();
    } catch {
      if (!signal.aborted && (action === 'accept' || action === 'decline')) {
        await load(true);
        setError(shellText('Impossible de traiter cette proposition.'));
      } else if (!signal.aborted) setError(action === 'archive' ? shellText("Impossible de modifier l’archivage. Réessayez.") : shellText("Impossible de marquer la notification. Réessayez."));
    }
  }
  async function markAllRead() {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    setError('');
    try {
      await readAllNotifications(options,signal);
      if (signal.aborted) return;
      options.onUnreadCount?.(0);
      setUnreadCount(0);
      await load();
    } catch {
      if (!signal.aborted) setError(shellText("Impossible de marquer toutes les notifications comme lues. Réessayez."));
    } finally {
      if (!signal.aborted) setMarkingAll(false);
    }
  }
  return <>
    <NotificationHeader attachActions={attachActions} filter={filter} onFilter={setFilter}
      filterButton={filterButton} loading={loading} onRefresh={() => void load()}
      hasItems={Boolean(visibleItems?.length)} canMarkAll={!archived && unreadCount>0 && !loading && !markingAll}
      onMarkAll={() => void markAllRead()}/>
    <p role="status">{loading ? shellText("Chargement des notifications…") : visibleItems?.length === 0 ? <>
      <span data-inbox-empty-icon="" aria-hidden="true"><Icon svg={IconCheck20}/></span>
      {filter === 'archived' ? shellText("Aucune notification archivée.") : filter === 'unread' ? shellText("Aucune notification non lue.") : shellText("Vous êtes à jour.")}
    </> : null}</p>
    <p role="alert">{error}{error && !items && <button type="button" onClick={() => void load()}>{shellText("Actualiser")}</button>}</p>
    <NotificationFeed items={visibleItems ?? []} onAction={onAction} onManage={options.onManageRequests} onOpenPage={options.onOpenPage}/>
  </>;
}

export function mountNotificationList(container: HTMLElement, options?: NotificationListOptions) {
  const panel = document.createElement('section');
  panel.setAttribute('data-blok-notifications', '');
  container.append(panel);
  const root = createRoot(panel);
  const actions = document.createElement('span');
  actions.style.display = 'contents';
  let mounted: () => void;
  const ready = new Promise<void>(resolve => { mounted = resolve; });
  const attachActions = (slot: HTMLSpanElement | null) => {
    if (slot) { slot.append(actions); mounted(); }
  };
  const handle = createRef<ListHandle>();
  // The shell mounts its pin and close controls and focuses the sheet synchronously.
  flushSync(() => root.render(options
    ? <NotificationList options={options} handle={handle} attachActions={attachActions}/>
    : <><header data-notification-header=""><h2>{shellText("Notifications")}</h2><span data-inbox-actions="" ref={attachActions}/></header>
        <p role="status"><span data-inbox-empty-icon="" aria-hidden="true"><Icon svg={IconCheck20}/></span>{shellText("Aucune notification dans cet espace local.")}</p></>));
  return {
    actions, ready,
    refresh: async () => { await handle.current?.refresh(); },
    destroy() { root.unmount(); panel.remove(); },
  };
}
