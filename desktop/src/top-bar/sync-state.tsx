/**
 * The synchronisation badge in the top bar.
 *
 * It replaces a sentence that sat permanently in the bottom-right corner of
 * every page — always present, therefore never read. The badge shows up only
 * when something is off, and the detail waits behind a hover.
 */
import {useHoverTooltip} from '../calendarcn/hooks/use-hover-tooltip';
import {syncBadge, type SyncState as State} from '../sync-badge';

export function SyncState({state, pending}: {state: State; pending: number}) {
  // The shell's own hover hook: it waits 500 ms, like every other hint here,
  // instead of popping up the instant the pointer crosses the badge.
  const hover = useHoverTooltip();
  const badge = syncBadge(state, pending);

  if (!badge) return null;

  return (
    <span
      data-desktop-sync-badge=""
      data-tone={badge.tone}
      onPointerEnter={hover.scheduleOpen}
      onPointerLeave={hover.scheduleClose}
      onFocus={hover.scheduleOpen}
      onBlur={hover.scheduleClose}
      // Announced to screen readers, as the sentence it replaces was.
      role="status"
      tabIndex={0}
    >
      {badge.label}
      {hover.isOpen && (
        <span data-desktop-sync-hint="" role="tooltip">
          {badge.hint}
        </span>
      )}
    </span>
  );
}
