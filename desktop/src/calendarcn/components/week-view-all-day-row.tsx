"use client";

import {shellText} from '../../shell-i18n';
import type React from "react";
import { createCalendarPortal as createPortal } from "../portal";
import { cn } from "../lib/utils";
import { isSameDay } from "date-fns";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useDoubleClick } from "../hooks/use-double-click";
import {
  calculateAllDayEventRows,
  getAllDayEventRange,
} from "../lib/event-utils";
import { TimeGridScrollArea } from "./time-grid-scroll-area";
import { AllDayEventItem } from "./calendar-event-item";
import { AllDayEventDraft } from "./event-draft";
import type {
  CalendarEvent,
  EventItemPopoverProps,
  WeekViewAllDayRowProps,
} from "./week-view-types";

// Shared by the event, its drag preview and the stack geometry (CSS pixels).
const ALL_DAY_EVENT_HEIGHT = 20;
const ALL_DAY_ROW_GAP = 2;

/** Events in the row, and anything else that takes its own presses */
const ALL_DAY_ROW_TARGET_SELECTOR = "[data-event-id], button, [role=button]";

/**
 * All-day row for displaying all-day events
 * Shows "All-day" label on the left with day columns. Its empty space
 * creates all-day events the way Notion Calendar does: a double-click on a
 * day starts one there (`onEventCreate`) and a press that drags across days
 * draws one over them (`onEventDrawPointerDown`).
 */
export function WeekViewAllDayRow({
  days,
  allDayEvents = [],
  maxHeight = 260,
  onEventClick,
  selectedEventId,
  onEventCreate,
  onEventDrawPointerDown,
  scrollStyle,
  allDayResizeState,
  onAllDayResizePointerDown,
  allDayScrollContentRef,
  onEventChange,
  onContextMenuOpenChange,
  showEventPopover,
  onEventPopoverExpand,
  onEventPopoverClose,
  visibleStartIndex,
  viewportStart = visibleStartIndex ?? 0,
  isPanning = false,
  visibleCount,
  dayColumnWidth,
  highlightedDate,
  timeAxisWidth,
  className,
}: WeekViewAllDayRowProps) {
  const allEventRows = calculateAllDayEventRows(allDayEvents, days);

  // A partially revealed column already belongs to the viewport.
  const viewportEnd = viewportStart + (visibleCount ?? days.length);
  const eventRows = allEventRows.filter(
    ({ startColumn, endColumn }) => endColumn + 1 > viewportStart && startColumn < viewportEnd,
  );
  const maxRow =
    eventRows.length > 0 ? Math.max(...eventRows.map((r) => r.row)) + 1 : 0;
  const contentHeight =
    Math.max(1, maxRow) * (ALL_DAY_EVENT_HEIGHT + ALL_DAY_ROW_GAP);

  const rowHeight = ALL_DAY_EVENT_HEIGHT + ALL_DAY_ROW_GAP;
  const maxPanelHeight = Math.max(rowHeight, maxHeight);
  const [preferredHeight, setPreferredHeight] = useState<number | null>(null);
  const autoHeight = Math.min(contentHeight, 5.5 * rowHeight);
  const settledHeight = useRef(autoHeight);
  useLayoutEffect(() => {
    if (!isPanning) settledHeight.current = autoHeight;
  }, [isPanning, autoHeight]);
  const height = Math.min(preferredHeight ?? (isPanning ? settledHeight.current : autoHeight), maxPanelHeight);
  const viewportId = useId();
  const drag = useRef<{ id: number; y: number; height: number } | null>(null);

  const resizeTo = (next: number) =>
    setPreferredHeight(Math.round(Math.max(rowHeight, Math.min(maxPanelHeight, next))));

  const isMoveDrag =
    allDayResizeState?.isResizing && allDayResizeState.edge === "move";

  const isDoubleClick = useDoubleClick();

  /** The day whose column a press or click on the row's empty space is in */
  const getEmptyDayAt = (e: React.MouseEvent<HTMLDivElement>): Date | null => {
    if (!(e.target instanceof Element)) return null;
    if (e.target.closest(ALL_DAY_ROW_TARGET_SELECTOR)) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const index = Math.floor(
      ((e.clientX - rect.left) / rect.width) * days.length,
    );
    return days[index]?.date ?? null;
  };

  /** A press on empty space may become a drag that draws an all-day event */
  const handleRowPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onEventDrawPointerDown) return;
    const day = getEmptyDayAt(e);
    if (day) onEventDrawPointerDown(e, day);
  };

  /**
   * A double-click on a day's empty space creates an all-day event there.
   * A single click is left to bubble, so the view clears the selection.
   */
  const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const day = getEmptyDayAt(e);
    if (!day || !isDoubleClick(e) || !onEventCreate) return;
    e.stopPropagation();
    onEventCreate(getAllDayEventRange(day));
  };

  return (
    <div
      className={cn(
        "relative flex border-t border-t-calendar-day-line border-b-[3px] border-b-calendar-all-day-divider bg-background",
        className,
      )}
    >
      {/* All-day label, as wide as the time axis below it */}
      <div
        id={viewportId + "-label"}
        className="text-muted-foreground flex w-16 flex-shrink-0 items-start justify-end pr-1.5 pt-1 text-[11px] leading-[18px] font-medium"
        style={
          timeAxisWidth === undefined ? undefined : { width: timeAxisWidth }
        }
      >
        {shellText("Toute la journée")}
      </div>

      {/* Day columns for all-day events - wrapped for scroll sync */}
      <TimeGridScrollArea viewportId={viewportId} className="min-w-0 flex-1" height={height}>
        <div className="overflow-clip">
          <div ref={allDayScrollContentRef} style={scrollStyle}>
            <div
              className="relative select-none"
              style={{ minHeight: Math.max(contentHeight, height) }}
              onPointerDown={handleRowPointerDown}
              onClick={handleRowClick}
            >
              {/* Background grid */}
              <div
                aria-hidden
                className="absolute inset-0 grid"
                style={{ gridTemplateColumns: `repeat(${days.length}, 1fr)` }}
              >
                {days.map((day) => {
                  const isWeekend =
                    day.date.getDay() === 0 || day.date.getDay() === 6;
                  return (
                    <div
                      key={day.date.toISOString()}
                      className={cn(
                        "border-l-calendar-day-line border-l first:border-l-0 h-full",
                        isWeekend && "bg-calendar-weekend",
                        highlightedDate &&
                          isSameDay(day.date, highlightedDate) &&
                          "column-highlight",
                      )}
                    />
                  );
                })}
              </div>

              {/* The all-day event being created, under the events: its days, tinted */}
              <AllDayEventDraft
                days={days}
                visibleStartIndex={visibleStartIndex}
                visibleCount={visibleCount}
              />

              {/* Events */}
              <div className="relative">
                {eventRows.map(({ event, startColumn, endColumn, row }) => {
                  const isBeingResized =
                    allDayResizeState?.eventId === event.id &&
                    allDayResizeState.isResizing;
                  const isBeingMoved =
                    isBeingResized && allDayResizeState.edge === "move";

                  // For move: ghost stays at original, event renders at target
                  // For resize: event renders at target (current columns)
                  const displayStartColumn = isBeingResized
                    ? isBeingMoved
                      ? startColumn
                      : allDayResizeState.currentStartColumn
                    : startColumn;
                  const displayEndColumn = isBeingResized
                    ? isBeingMoved
                      ? endColumn
                      : allDayResizeState.currentEndColumn
                    : endColumn;

                  return (
                    <AllDayEventRow
                      key={event.id}
                      event={event}
                      startColumn={displayStartColumn}
                      endColumn={displayEndColumn}
                      row={row}
                      totalColumns={days.length}
                      days={days}
                      onEventClick={onEventClick}
                      isSelected={event.id === selectedEventId}
                      onAllDayResizePointerDown={onAllDayResizePointerDown}
                      originalStartColumn={startColumn}
                      originalEndColumn={endColumn}
                      isBeingResized={isBeingResized}
                      isBeingMoved={isBeingMoved}
                      onEventChange={onEventChange}
                      onContextMenuOpenChange={onContextMenuOpenChange}
                      showEventPopover={showEventPopover}
                      onEventPopoverExpand={onEventPopoverExpand}
                      onEventPopoverClose={onEventPopoverClose}
                      visibleStartIndex={viewportStart}
                      visibleEndIndex={viewportEnd - 1}
                    />
                  );
                })}

                {/* Placeholder at target position during move */}
                {isMoveDrag &&
                  (() => {
                    const movedRow = eventRows.find(
                      (r) => r.event.id === allDayResizeState.eventId,
                    );
                    if (!movedRow) return null;
                    return (
                      <AllDayPlaceholderRow
                        event={movedRow.event}
                        startColumn={allDayResizeState.currentStartColumn}
                        endColumn={allDayResizeState.currentEndColumn}
                        row={movedRow.row}
                        totalColumns={days.length}
                      />
                    );
                  })()}
              </div>
            </div>
          </div>
        </div>
      </TimeGridScrollArea>
      <div
        role="separator"
        tabIndex={0}
        aria-labelledby={viewportId + "-label"}
        aria-orientation="horizontal"
        aria-controls={viewportId}
        aria-valuemin={rowHeight}
        aria-valuemax={maxPanelHeight}
        aria-valuenow={height}
        className="absolute inset-x-0 -bottom-[3px] z-30 h-[6px] cursor-row-resize touch-none focus-visible:outline-2 focus-visible:outline-ring"
        onClick={e => e.stopPropagation()}
        onDoubleClick={() => setPreferredHeight(null)}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, y: e.clientY, height };
        }}
        onPointerMove={e => {
          const origin = drag.current;
          if (origin?.id === e.pointerId) resizeTo(origin.height + e.clientY - origin.y);
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={e => {
          const targets: Record<string, number> = {
            ArrowUp: height - rowHeight, ArrowDown: height + rowHeight,
            Home: rowHeight, End: maxPanelHeight,
          };
          if (!(e.key in targets)) return;
          e.preventDefault();
          e.stopPropagation();
          resizeTo(targets[e.key]);
        }}
      />

      {/* Floating drag copy via portal */}
      {isMoveDrag &&
        allDayResizeState.clientX != null &&
        allDayResizeState.clientY != null &&
        (() => {
          const movedRow = eventRows.find(
            (r) => r.event.id === allDayResizeState.eventId,
          );
          if (!movedRow) return null;
          const span = movedRow.endColumn - movedRow.startColumn + 1;
          const colWidthPx = dayColumnWidth ?? 100;
          const floatingWidth = span * colWidthPx;
          const offsetX = allDayResizeState.cursorOffsetX ?? 0;

          return createPortal(
            <div
              aria-hidden
              className="pointer-events-none"
              style={{
                position: "fixed",
                top: 0,
                left: 0,
                width: "100vw",
                height: "100vh",
                zIndex: 9999,
              }}
            >
              <div
                style={{
                  position: "fixed",
                  left: `${allDayResizeState.clientX - offsetX}px`,
                  top: `${allDayResizeState.clientY - (allDayResizeState.cursorOffsetY ?? 12)}px`,
                  width: `${floatingWidth}px`,
                  height: ALL_DAY_EVENT_HEIGHT,
                }}
              >
                <AllDayEventItem
                  event={movedRow.event}
                  spanStart
                  spanEnd
                  dragVariant="dragging"
                />
              </div>
            </div>,
            document.body,
          );
        })()}
    </div>
  );
}

interface AllDayEventRowProps extends EventItemPopoverProps {
  event: CalendarEvent;
  startColumn: number;
  endColumn: number;
  row: number;
  totalColumns: number;
  days: WeekViewAllDayRowProps["days"];
  onEventClick?: (event: CalendarEvent) => void;
  isSelected?: boolean;
  onAllDayResizePointerDown?: WeekViewAllDayRowProps["onAllDayResizePointerDown"];
  originalStartColumn: number;
  originalEndColumn: number;
  isBeingResized?: boolean;
  isBeingMoved?: boolean;
  /** Callback when an event is changed (e.g. color change from context menu) */
  onEventChange?: (event: CalendarEvent) => void;
  /** Callback when context menu open state changes */
  onContextMenuOpenChange?: (open: boolean) => void;
  /** Index of the first visible column (for sticky-title offset) */
  visibleStartIndex?: number;
  visibleEndIndex: number;
}

function AllDayEventRow({
  event,
  startColumn,
  endColumn,
  row,
  totalColumns,
  days,
  onEventClick,
  isSelected,
  onAllDayResizePointerDown,
  originalStartColumn,
  originalEndColumn,
  isBeingResized,
  isBeingMoved,
  onEventChange,
  onContextMenuOpenChange,
  showEventPopover,
  onEventPopoverExpand,
  onEventPopoverClose,
  visibleStartIndex = 0,
  visibleEndIndex,
}: AllDayEventRowProps) {

  const left = (startColumn / totalColumns) * 100;
  const width = ((endColumn - startColumn + 1) / totalColumns) * 100;
  const top = ALL_DAY_ROW_GAP / 2 + row * (ALL_DAY_EVENT_HEIGHT + ALL_DAY_ROW_GAP);

  // During resize, both edges are always visible so force rounding on both sides
  const spanStart =
    isBeingResized || isSameDay(event.start, days[startColumn].date);
  const spanEnd = isBeingResized || isSameDay(event.end, days[endColumn].date);

  // Keep the label inside the visible portion of a bar crossing either edge.
  const span = endColumn - startColumn + 1;
  const titleOffsetPercent = 100 * Math.max(0, visibleStartIndex - startColumn) / span;
  const titleEndInsetPercent = 100 * Math.max(0, endColumn - visibleEndIndex) / span;

  const handleResizePointerDown = useCallback(
    (
      e: React.PointerEvent<HTMLElement>,
      ev: CalendarEvent,
      edge: "left" | "right" | "move",
    ) => {
      onAllDayResizePointerDown?.(
        e,
        ev,
        edge,
        originalStartColumn,
        originalEndColumn,
      );
    },
    [onAllDayResizePointerDown, originalStartColumn, originalEndColumn],
  );

  return (
    <div
      className="absolute"
      style={{
        left: `${left}%`,
        width: `${width}%`,
        top: `${top}px`,
        height: ALL_DAY_EVENT_HEIGHT,
        paddingLeft: "2px",
        paddingRight: "2px",
      }}
    >
      <AllDayEventItem
        event={event}
        isSelected={isBeingMoved ? false : isSelected}
        onClick={onEventClick}
        spanStart={spanStart}
        spanEnd={spanEnd}
        onResizePointerDown={handleResizePointerDown}
        onEventChange={onEventChange}
        onContextMenuOpenChange={onContextMenuOpenChange}
        showEventPopover={showEventPopover}
        onEventPopoverExpand={onEventPopoverExpand}
        onEventPopoverClose={onEventPopoverClose}
        titleOffsetPercent={titleOffsetPercent}
        titleEndInsetPercent={titleEndInsetPercent}
        dragVariant={isBeingMoved ? "ghost" : undefined}
        isResizing={isBeingResized && !isBeingMoved}
      />
    </div>
  );
}

/** Placeholder border-only outline rendered at the target position during move */
function AllDayPlaceholderRow({
  event,
  startColumn,
  endColumn,
  row,
  totalColumns,
}: {
  event: CalendarEvent;
  startColumn: number;
  endColumn: number;
  row: number;
  totalColumns: number;
}) {
  const left = (startColumn / totalColumns) * 100;
  const width = ((endColumn - startColumn + 1) / totalColumns) * 100;
  const top = ALL_DAY_ROW_GAP / 2 + row * (ALL_DAY_EVENT_HEIGHT + ALL_DAY_ROW_GAP);

  return (
    <div
      aria-hidden
      className="absolute pointer-events-none"
      style={{
        left: `${left}%`,
        width: `${width}%`,
        top: `${top}px`,
        height: ALL_DAY_EVENT_HEIGHT,
        paddingLeft: "2px",
        paddingRight: "2px",
        zIndex: 25,
      }}
    >
      <AllDayEventItem
        event={event}
        spanStart
        spanEnd
        dragVariant="placeholder"
      />
    </div>
  );
}
