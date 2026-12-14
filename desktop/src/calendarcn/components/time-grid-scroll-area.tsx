import { ScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode, Ref } from "react";

/** An overlay thumb lets the hour lines and the all-day strip share the entire day width. */
export function TimeGridScrollArea({
  children, className, height, viewportId, viewportRef,
}: {
  children: ReactNode;
  className: string;
  height?: number;
  viewportId?: string;
  viewportRef?: Ref<HTMLDivElement>;
}) {
  return (
    <ScrollArea.Root className={className} style={{ height }}>
      <ScrollArea.Viewport
        id={viewportId}
        ref={viewportRef}
        className="h-full min-h-0 overflow-y-auto overscroll-y-contain"
        style={{ overflowX: "hidden", overflowY: "auto" }}
      >
        <ScrollArea.Content style={{ minWidth: 0 }}>{children}</ScrollArea.Content>
      </ScrollArea.Viewport>
      <ScrollArea.Scrollbar className="z-20 w-2 p-px opacity-0 data-[hovering]:opacity-100 data-[scrolling]:opacity-100 focus-within:opacity-100">
        <ScrollArea.Thumb className="w-full rounded-full bg-muted-foreground/50" />
      </ScrollArea.Scrollbar>
    </ScrollArea.Root>
  );
}
