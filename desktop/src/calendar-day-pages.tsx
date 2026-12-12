import { useEffect, useRef, useState } from 'react';
import { shellText } from './shell-i18n';
import { dayHeading, renderDayPages, type DayEntry } from './day-pages';

const iso = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const note = (attribute: string, text: string): HTMLElement => {
  const element = document.createElement('p');
  element.setAttribute(attribute, '');
  element.textContent = text;
  return element;
};

/** Sous le mini-calendrier : les pages du jour choisi, avec la raison de chacune. */
export function CalendarDayPages({ day, load, open, create }: {
  day: Date;
  load(day: string): Promise<DayEntry[]>;
  open(pageId: string, blockId?: string): void;
  /** Crée la page de ce jour. Absent quand l'espace est en lecture seule. */
  create?(day: string): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(true);
  const value = iso(day);
  useEffect(() => {
    let live = true;
    // The previous day's rows stay until the next ones arrive: no jump through a one-line state.
    if (!host.current?.firstChild) host.current?.replaceChildren(note('data-day-pages-loading', shellText('Chargement…')));
    setBusy(true);
    const show = (content: HTMLElement): void => {
      if (!live) return;
      host.current?.replaceChildren(content);
      setBusy(false);
    };
    load(value).then(
      (entries) => show(renderDayPages(entries, open, create && (() => create(value)))),
      () => show(note('data-day-pages-empty', shellText('Les pages de ce jour sont indisponibles.'))),
    );
    return () => { live = false; };
  }, [value, load, open, create]);
  return (
    <section data-calendar-day-pages="" aria-label={shellText('Pages du jour')}>
      <h3 data-day-pages-heading="">{dayHeading(value)}</h3>
      <div ref={host} aria-busy={busy} />
    </section>
  );
}
