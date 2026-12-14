import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import './src/calendarcn/theme.css';
import './src/calendar-layout.css';
import { CalendarGrid } from './src/calendar-grid-cn';
import type { ViewType } from './src/calendarcn/components/calendar-types';

function Harness() {
  const [date, setDate] = useState(new Date());
  const [view, setView] = useState<ViewType>('week');
  const w = window as unknown as {flickDate: Date; flickView: ViewType; setFlickView(v: ViewType): void};
  w.flickDate = date; w.flickView = view; w.setFlickView = setView;
  return <div className="blok-calendarcn dark" style={{height:'100%'}}><CalendarGrid
    date={date} view={view} events={[]} hour12={false} loading={false} canCreate={false}
    keyOf={e => e.id} ownerOf={() => undefined} canEdit={() => false}
    onOpen={() => {}} onMove={() => {}}
    onNavigate={(next, nextView) => { setDate(next); setView(nextView); }}/></div>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
