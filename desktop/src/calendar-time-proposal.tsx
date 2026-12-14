import {useState} from 'react';
import {format} from 'date-fns';
import {fromZonedWallClock, toZonedWallClock} from './calendarcn/lib/time-zones';
import {Button} from './calendarcn/components/ui/button';
import {Input} from './calendarcn/components/ui/input';
import {readTimeZone} from './display-preferences';
import {shellLocale, shellText} from './shell-i18n';
import type {CalendarEvent, CalendarStore} from './calendar-store';

interface Props {
  event: CalendarEvent;
  remote: NonNullable<CalendarStore['remote']>;
  onChanged(): void;
}

export function CalendarTimeProposal({event, remote, onChanged}: Props) {
  const [submitted, setSubmitted] = useState(event.proposedStart);
  const [input, setInput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const zone = readTimeZone();
  const fieldValue = (start:string) => event.allDay ? start : format(toZonedWallClock(new Date(start), zone), "yyyy-MM-dd'T'HH:mm");
  const display = (start:string) => new Intl.DateTimeFormat(shellLocale(), event.allDay
    ? {dateStyle:'medium',timeZone:'UTC'} : {dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(new Date(start));

  async function submit() {
    if (!input || busy) return;
    setError('');
    setBusy(true);
    try {
      const start = event.allDay ? input : fromZonedWallClock(new Date(input),zone).toISOString();
      if (fieldValue(start) !== input) throw new Error(shellText('Cette heure n’existe pas dans ce fuseau.'));
      await remote.client.request(remote.base + '/' + encodeURIComponent(event.id) + '/proposals', {
        method:'PUT',body:JSON.stringify({start,revision:event.revision}),
      });
      setSubmitted(start);
      setInput(null);
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : shellText('Impossible d’envoyer la proposition.'));
    } finally { setBusy(false); }
  }

  return <div className="space-y-1 px-2 py-1 text-sm">
    {submitted && <p role="status">{shellText('Créneau proposé · {date}', {date:display(submitted)})}</p>}
    {input === null
      ? <Button type="button" size="sm" variant="ghost" onClick={()=>setInput(fieldValue(submitted ?? event.start))}>
          {submitted ? shellText('Modifier la proposition') : shellText('Proposer un autre créneau')}
        </Button>
      : <form className="space-y-2" onSubmit={e=>{ e.preventDefault(); void submit(); }}>
          <label className="block">{event.allDay ? shellText('Nouvelle date') : shellText('Nouveau début · {zone}', {zone})}
            <Input required type={event.allDay ? 'date' : 'datetime-local'} value={input} disabled={busy}
              onChange={e=>setInput(e.target.value)}/>
          </label>
          <div className="flex flex-wrap gap-1">
            <Button type="submit" size="sm" disabled={busy || !input || input===fieldValue(event.start)}>{shellText('Envoyer la proposition')}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={()=>{setInput(null);setError('');}}>{shellText('Annuler')}</Button>
          </div>
        </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
