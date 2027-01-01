import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { usePeek } from "./peek-slot.tsx";

export interface PeekSheetProps {
  /** Names the surface for shortcuts and tests. */
  readonly slot: "file-peek" | "terminal-peek" | "task-work-peek";
  /** The name of the dialog. */
  readonly label: string;
  /** `page` leaves the panes dimmed around it (rule M19). `fill` covers them exactly. */
  readonly width: "page" | "fill";
  /** False while `Esc` belongs to the content, as in a terminal that this page controls. */
  readonly escapeCloses?: boolean;
  readonly header: ReactNode;
  readonly children: ReactNode;
}

/**
 * The sheet of a peek, over the panes of the Space in front. It takes the keyboard when it opens,
 * unless something in it has it, and never changes the size of what lies under it.
 */
export function PeekSheet(props: PeekSheetProps) {
  return <PeekFrame {...props} onClose={usePeek().close} />;
}

/** The same sheet over a page that opens and closes it by itself. */
export function PeekFrame({
  slot,
  label,
  width,
  escapeCloses = true,
  header,
  children,
  onClose: close,
}: PeekSheetProps & { readonly onClose: () => void }) {
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    const { current } = sheet;
    if (!current?.contains(document.activeElement)) current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!escapeCloses) return;
    // On the window: a menu, a search field or a selection inside takes its `Esc` first.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [escapeCloses, close]);
  const page = width === "page";
  return (
    <>
      {page && (
        <div
          aria-hidden="true"
          data-slot="peek-veil"
          className="absolute inset-0 rounded-card bg-fill-scrim/40"
          onClick={close}
        />
      )}
      <section
        ref={sheet}
        role="dialog"
        aria-modal="false"
        aria-label={label}
        data-slot={slot}
        tabIndex={-1}
        className={cn(
          "absolute flex flex-col overflow-hidden text-fg outline-none",
          page
            ? "ring-hairline inset-2 mx-auto max-w-208 rounded-panel bg-surface-popover shadow-modal ring-line-overlay sm:inset-8"
            : "ring-hairline inset-0 rounded-card bg-surface-card ring-line",
        )}
      >
        <header
          data-slot="peek-header"
          className="flex h-11 flex-none items-center gap-2 pr-2 pl-3.5"
        >
          {header}
        </header>
        <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
      </section>
    </>
  );
}
