"use client";

import { cn } from "../lib/utils";
import type { WeekViewTimeAxisProps } from "./week-view-types";

/**
 * Column of hour labels beside the grid, using CSS Grid with the same rows
 * as the main grid for guaranteed alignment. One column (4rem), like the
 * time zone and all-day labels above it. `labels` replaces the slots' own
 * labels: the time grid draws a second axis for a second time zone.
 */
export function WeekViewTimeAxis({
  hours,
  hourHeight,
  labels,
  endLabel,
  highlighted = false,
  className,
}: WeekViewTimeAxisProps) {
  return (
    // Hour labels are visual only: each event's label already reads its time
    <div
      aria-hidden
      className={cn(
        "grid w-16 flex-shrink-0",
        // The hours' own class sets their color: outrank it
        highlighted && "bg-primary [&>div]:text-primary-foreground",
        className,
      )}
      style={{
        gridTemplateRows: `repeat(${hours.length}, ${hourHeight}px)`,
        gridTemplateColumns: "1fr",
      }}
    >
      {hours.map((hourSlot, index) => {
        const label = labels ? labels[index] : hourSlot.label;
        return (
          <div
            key={hourSlot.hour}
            className="text-muted-foreground relative pr-2 text-right text-xs"
          >
            {label && (
              <span
                className={cn(
                  "absolute top-0 right-2 leading-none whitespace-nowrap",
                  index > 0 && "-translate-y-1/2",
                )}
              >
                {label}
              </span>
            )}
            {index === hours.length - 1 && endLabel && (
              <span className="absolute right-2 bottom-0 leading-none whitespace-nowrap">
                {endLabel}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
