import { createContext, use, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../ui/index.ts";

const OverPage = createContext<HTMLElement | null>(null);

/** The part of a Task page that scrolls, with a place for what floats over it. */
export function TaskPageScroll({
  hasNotice,
  children,
}: {
  /** A notice of the page stands at its end. What floats keeps clear of it. */
  readonly hasNotice: boolean;
  readonly children: ReactNode;
}) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <section
        aria-label="Task"
        data-slot="task-detail-scroll"
        className="flex min-h-0 flex-1 justify-center overflow-y-auto px-10 pt-2 pb-16"
      >
        <OverPage value={place}>{children}</OverPage>
      </section>
      <div
        ref={setPlace}
        className={cn(
          "pointer-events-none absolute inset-x-0 flex justify-center",
          hasNotice ? "bottom-19" : "bottom-3",
        )}
      />
    </div>
  );
}

/** Draws its children over the Task page, where they stay while it scrolls. */
export function FloatOverTaskPage({ children }: { readonly children: ReactNode }) {
  const place = use(OverPage);
  return place && createPortal(children, place);
}
