import type { TerminalReference } from "@sigo/terminals/contract";
import { useRef, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import {
  TerminalScreen,
  useTerminalSession,
  type TerminalScreenProps,
} from "./terminal-screen.tsx";
import { TerminalStatus } from "./terminal-status.tsx";

/** What a page adds to a terminal pane. */
export interface TerminalPaneSlots extends Omit<TerminalScreenProps, "covered"> {
  /** Buttons at the end of the title row. */
  readonly actions?: ReactNode;
  /** Shown instead of the terminal, which stays mounted and connected under it, out of reach. */
  readonly overlay?: ReactNode;
}

/** One live terminal of a computer. It opens Observing; a click, a key or a paste takes control. */
export function TerminalPane({
  reference,
  title,
  actions,
  overlay,
  focused = true,
  fresh = false,
  ...screen
}: {
  reference: TerminalReference;
  title: string;
} & TerminalPaneSlots) {
  const session = useTerminalSession(reference, fresh);
  const section = useRef<HTMLElement>(null);
  return (
    <section
      ref={section}
      aria-label={title}
      data-slot="terminal-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col text-fg"
    >
      <div className="flex h-8 flex-none items-center gap-2 border-b border-line-hair px-3.5 text-body">
        <h1
          data-slot="pane-title"
          className={cn(
            "m-0 min-w-0 truncate text-body font-semibold",
            !focused && "text-fg-muted",
          )}
        >
          {title}
        </h1>
        <TerminalStatus session={session} />
        {actions && <div className="ms-auto flex flex-none items-center gap-1">{actions}</div>}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <TerminalScreen
          {...screen}
          session={session}
          frame={section}
          focused={focused}
          fresh={fresh}
          covered={Boolean(overlay)}
        />
        {overlay && <div className="absolute inset-0 flex flex-col bg-surface-card">{overlay}</div>}
      </div>
    </section>
  );
}
