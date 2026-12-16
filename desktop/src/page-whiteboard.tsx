import {shellText} from './shell-i18n';
import { createRoot } from 'react-dom/client';
import { openBoardSurface } from './whiteboard-scene';
import { mountProjectAtelier, type AtelierOptions } from './project-atelier';
import './page-whiteboard.css';

export { whiteboardPlacementTune } from './whiteboard-placement';

type View = 'document' | 'whiteboard' | 'atelier';
const LABELS: Record<View, string> = { document: 'Document', whiteboard: 'Tableau blanc', atelier: 'Atelier' };
interface Options {
  holder: HTMLElement;
  controls: HTMLElement;
  getEditor: Parameters<typeof openBoardSurface>[1];
  assets?: Parameters<typeof openBoardSurface>[2];
  initialView?: View;
  onViewChange?: (view: View) => void;
  /** Ajoute la vue Atelier ; lu à chaque ouverture pour suivre le dossier relié. */
  atelier?: () => AtelierOptions;
}

export function mountPageWhiteboard({
  holder,
  controls,
  getEditor,
  assets,
  initialView = 'document',
  onViewChange,
  atelier,
}: Options) {
  controls.classList.add('blok-page-views');
  const canvas = holder.closest('[data-desktop-document]')?.parentElement;
  const root = createRoot(controls);
  let view: View = initialView;
  let board: ReturnType<typeof openBoardSurface> | undefined;
  let workshop: {stage: HTMLElement; view: ReturnType<typeof mountProjectAtelier>} | undefined;
  const holderHidden = holder.hidden;
  const views: View[] = atelier ? ['document', 'whiteboard', 'atelier'] : ['document', 'whiteboard'];
  function closeWorkshop() {
    if (!workshop) return;
    workshop.view.destroy();
    workshop.stage.remove();
    workshop = undefined;
    holder.hidden = holderHidden;
  }
  function setView(requested: View) {
    const next = requested === 'atelier' && !atelier ? 'document' : requested;
    view = next;
    holder.dataset.pageView = next;
    canvas?.toggleAttribute('data-desktop-whiteboard', next === 'whiteboard');
    canvas?.toggleAttribute('data-desktop-atelier', next === 'atelier');
    if (next === 'whiteboard') board ??= openBoardSurface(holder, getEditor, assets);
    else {
      board?.destroy();
      board = undefined;
    }
    if (next === 'atelier' && atelier && !workshop) {
      const stage = document.createElement('div');
      stage.className = 'blok-atelier-stage';
      holder.before(stage);
      holder.hidden = true;
      workshop = {stage, view: mountProjectAtelier(stage, atelier())};
    } else if (next !== 'atelier') closeWorkshop();
    root.render(
      <div role="group" aria-label={shellText("Vue de la page")} className="blok-page-view-switch">
        {views.map((mode) => {
          const label = LABELS[mode];
          return (
            <button key={mode} type="button" aria-label={label} title={label}
              aria-pressed={view === mode} onClick={() => change(mode)}>
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                {mode === 'document' ? <>
                  <rect x="3.5" y="2" width="13" height="16" rx="2.5" />
                  <path d="M7 6h6M7 9.5h6M7 13h3.5" />
                </> : mode === 'atelier' ? <>
                  <rect x="2" y="3" width="16" height="14" rx="2.5" />
                  <path d="M6 8.5 8.5 11 6 13.5M10.5 13.5H14" />
                </> : <>
                  <path d="M4.5 2 7 4.5 4.5 7 2 4.5ZM7 4.5a9 9 0 0 1 9 9M4.5 7v6M7 15.5h6" />
                  <circle cx="4.5" cy="15.5" r="2.5" />
                  <rect x="13.5" y="13" width="4.5" height="5" rx="1" />
                </>}
              </svg>
            </button>
          );
        })}
      </div>,
    );
  }
  function change(next: View) {
    if (next === view) return;
    setView(next);
    onViewChange?.(next);
  }
  function onPlace() {
    change('whiteboard');
  }
  holder.addEventListener('blok:whiteboard-place', onPlace);
  setView(initialView);
  return {
    setView,
    refresh() {
      board?.refresh();
    },
    /** Relit le dossier relié (après « Relier » ou « Délier »). */
    refreshAtelier() {
      if (workshop && atelier) workshop.view.update(atelier());
    },
    destroy() {
      holder.removeEventListener('blok:whiteboard-place', onPlace);
      board?.destroy();
      closeWorkshop();
      canvas?.removeAttribute('data-desktop-whiteboard');
      canvas?.removeAttribute('data-desktop-atelier');
      delete holder.dataset.pageView;
      root.unmount();
    },
    get view() {
      return view;
    },
  };
}
