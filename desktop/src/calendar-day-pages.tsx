import { useEffect, useRef } from 'react';
import { shellText } from './shell-i18n';
import { renderDayPages, type DayEntry } from './day-pages';

const iso = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Sous le mini-calendrier : les pages du jour choisi, avec la raison de chacune. */
export function CalendarDayPages({ day, load, open }: {
  day: Date;
  load(day: string): Promise<DayEntry[]>;
  open(pageId: string, blockId?: string): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const value = iso(day);
  useEffect(() => {
    let live = true;
    host.current?.replaceChildren(document.createTextNode(shellText('Chargement…')));
    load(value).then(
      (entries) => { if (live) host.current?.replaceChildren(renderDayPages(entries, open)); },
      () => { if (live) host.current?.replaceChildren(document.createTextNode(shellText('Les pages de ce jour sont indisponibles.'))); },
    );
    return () => { live = false; };
  }, [value, load, open]);
  return (
    <section data-calendar-day-pages="" aria-label={shellText('Pages du jour')}>
      <h3>{shellText('Pages du jour')}</h3>
      <div ref={host} />
    </section>
  );
}
