import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { CalendarStore } from './calendar-store';
import type { CalendarWorkspaces } from './calendar-workspaces';
import type { WorkspaceRef } from './workspace-registry';
import { BlokCalendar } from './calendar-app-blok';
import type { DayEntry } from './day-pages';

export interface CalendarOptions {
  store: CalendarStore;
  pages: Array<{ id: string; title: string }>;
  openPage(id: string): void;
  /** Les pages d'un jour (créées, modifiées, datées, qui le citent), sous le mini-calendrier. */
  loadDay?(day: string): Promise<DayEntry[]>;
  /** Ouvre une page, au bloc qui cite le jour quand il y en a un. */
  openPageAt?(id: string, blockId?: string): void;
  /** Crée la page d'un jour qui n'a pas encore la sienne. Absent en lecture seule. */
  createDayPage?(day: string): void;
  workspaces?: CalendarWorkspaces;
  openWorkspacePage?(ref: WorkspaceRef, id: string): void;
  canEdit: boolean;
  onClose(): void;
  onToggleSidebar?(): void;
}

export function mountCalendar(host: HTMLElement, options: CalendarOptions) {
  const container = document.createElement('div');
  container.className = 'blok-calendarcn blok-calendar';
  host.append(container);
  const root = createRoot(container);
  root.render(createElement(BlokCalendar, {options, container}));
  return { destroy() { root.unmount(); container.remove(); } };
}
