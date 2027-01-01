import { createContext, use, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../ui/index.ts";
import { pageEntryKey } from "../account/page-location.ts";
import { useKeptScroll } from "./use-kept-scroll.ts";

const OverPage = createContext<HTMLElement | null>(null);

/** One grid for what is read, what floats over it and the next step below it, so that they share a left edge. */
const GRID_CLASS = "flex justify-center gap-16 px-8";
const COLUMN_CLASS = "min-w-0 max-w-180 flex-1";

/**
 * The part of a Task page that scrolls, with its bar at the edge of the page, and a place for what floats over it
 * (DeskTaskDetail board, decision 0273).
 */
export function TaskPageScroll({
  notice,
  footer,
  beside,
  opensAt = "where it was left",
  children,
}: {
  /** A link to a comment leads there, also when the page was open before. */
  readonly opensAt?: "comment" | "where it was left";
  /** A notice of the page stands at its end. What floats keeps clear of it. */
  readonly notice: ReactNode;
  /** The next step. It keeps its room, so it covers nothing that is read. */
  readonly footer?: ReactNode;
  /** The facts or the earlier versions. They stay while the page scrolls. */
  readonly beside?: ReactNode;
  readonly children: ReactNode;
}) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const scroller = useRef<HTMLElement>(null);
  useKeptScroll(scroller, () => {
    const entry = pageEntryKey();
    return opensAt === "comment" || entry === undefined ? undefined : `task:${entry}`;
  });
  const spacer = beside && <span aria-hidden="true" className="w-64 flex-none" />;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <section
          ref={scroller}
          aria-label="Task"
          data-slot="task-detail-scroll"
          className="@container-size min-h-0 flex-1 overflow-y-auto"
        >
          <div className={cn(GRID_CLASS, "pt-6 pb-16")}>
            <div className={cn(COLUMN_CLASS, "flex flex-col gap-5")}>
              <OverPage value={place}>{children}</OverPage>
            </div>
            {beside && (
              <div className="sticky top-6 -mx-2 flex max-h-[calc(100cqh-1.5rem)] w-68 flex-none self-start overflow-y-auto px-2 pb-6">
                {beside}
              </div>
            )}
          </div>
        </section>
        <div className={cn(GRID_CLASS, "pointer-events-none absolute inset-x-0 bottom-0")}>
          <div className={cn(COLUMN_CLASS, "relative")}>
            <div
              ref={setPlace}
              className={cn(
                "absolute inset-x-0 flex justify-center",
                notice ? "bottom-19" : "bottom-3",
              )}
            />
            {notice}
          </div>
          {spacer}
        </div>
      </div>
      {footer && (
        <div className={cn(GRID_CLASS, "flex-none")}>
          {/* Its words stand under the text, so the card is wider by its padding. */}
          <div className={COLUMN_CLASS}>
            <div className="-mx-4 flex flex-col">{footer}</div>
          </div>
          {spacer}
        </div>
      )}
    </div>
  );
}

/** Draws its children over the Task page, where they stay while it scrolls. */
export function FloatOverTaskPage({ children }: { readonly children: ReactNode }) {
  const place = use(OverPage);
  return place && createPortal(children, place);
}
