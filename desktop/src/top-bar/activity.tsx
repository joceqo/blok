import {useEffect, useState} from 'react';
import {Clock3} from 'lucide-react';
import {Popover} from '@base-ui/react/popover';
import {Avatar} from '../components';
import {activityTime, type ActivityEntry, type PageActivity} from '../page-activity';
import {shellLocale, shellText} from '../shell-i18n';
import type {PageToolbarOptions} from './types';

function ActivityRow({entry, label, now}: {entry: ActivityEntry; label: string; now: number}) {
  const date = new Date(entry.at);
  const name = entry.name || shellText('Auteur inconnu');
  return <li><Avatar name={name} mark={entry.name ? undefined : '?'}/>
    <span>{label} <strong>{name}</strong></span>
    <time dateTime={date.toISOString()} title={date.toLocaleString(shellLocale())}>{activityTime(entry.at, now)}</time>
  </li>;
}

export function Activity({load, container, revision}: {revision: number; load: NonNullable<PageToolbarOptions['loadActivity']>; container: HTMLElement}) {
  const [open, setOpen] = useState(false);
  const [request, refresh] = useState(0);
  const [activity, setActivity] = useState<PageActivity>();
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void load(controller.signal).then(result => {
      if (!controller.signal.aborted) { setActivity(result); setNow(Date.now()); }
    }).catch(() => {
      if (!controller.signal.aborted) { setActivity(undefined); setFailed(true); }
    });
    return () => controller.abort();
  }, [load, request, revision]);
  const last = activity?.edited;
  const label = last ? shellText('Dernière modification · {date}', {date: activityTime(last.at, now)}) : shellText('Activité');
  return <Popover.Root open={open} onOpenChange={next => {setOpen(next); if (next) refresh(n => n + 1);}}>
    <Popover.Trigger data-page-activity-trigger="" aria-label={label} title={label}>
      <Clock3 size={15} aria-hidden="true"/><span>{label}</span>
    </Popover.Trigger>
    <Popover.Portal container={container}>
      <Popover.Positioner className="page-activity-positioner" sideOffset={5} align="start">
        <Popover.Popup className="page-activity-panel">
          <Popover.Title>{shellText('Activité')}</Popover.Title>
          {last || activity?.created ? <ul>
            {last && <ActivityRow label={shellText('Modifiée par')} entry={last} now={now}/>}
            {activity?.created && <ActivityRow label={shellText('Créée par')} entry={activity.created} now={now}/>}
          </ul> : <p role="status">{failed ? shellText('Activité indisponible') : activity ? shellText('Aucune activité enregistrée') : shellText('Chargement…')}</p>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
