import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

import { cn, toast } from "../../ui/index.ts";
import { acceptInserts } from "./terminal-inserts.ts";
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
  readonly fontSize?: number | undefined;
  readonly wrapTitle?: ((title: ReactNode) => ReactNode) | undefined;
  /** Shown instead of the terminal, which stays mounted and connected under it, out of reach. */
  readonly overlay?: ReactNode;
}

/** While Chat covers the terminal, a path goes into its message, where the cursor is. */
function insertInMessage(pane: HTMLElement | null, text: string): boolean {
  const field = pane?.querySelector<HTMLTextAreaElement>('[data-slot="terminal-overlay"] textarea');
  if (!field || field.disabled) return false;
  const { selectionStart, selectionEnd, value } = field;
  const joined = selectionStart > 0 && !/\s/.test(value.charAt(selectionStart - 1));
  field.focus({ preventScroll: true });
  field.setRangeText(joined ? ` ${text}` : text, selectionStart, selectionEnd, "end");
  // The field belongs to React, which hears of a change only by its event.
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return true;
}

/** One live terminal of a computer. It opens Observing; a click, a key or a paste takes control. */
export function TerminalPane({
  reference,
  title,
  actions,
  fontSize,
  wrapTitle,
  overlay,
  focused = true,
  fresh = false,
  ...screen
}: {
  reference: TerminalReference;
  title: string;
} & TerminalPaneSlots) {
  const session = useTerminalSession(reference, fresh, fontSize);
  const live = useStore(session.store, ({ link }) => link.kind === "live");
  const section = useRef<HTMLElement>(null);
  const insert = useEffectEvent((text: string) => {
    if (overlay) return insertInMessage(section.current, text);
    if (!live) return false;
    session.insert(text);
    session.focus();
    return true;
  });
  const { environmentId, coreId, terminalId } = reference;
  const image = useEffectEvent((file: File) => {
    if (overlay || !live) {
      toast.error("Open the connected terminal and choose the image again.");
      return;
    }
    session.images.insert(file);
    session.focus();
  });
  useEffect(
    () =>
      acceptInserts(
        { environmentId, coreId, terminalId },
        {
          insert: (text) => insert(text),
          image: (file) => image(file),
        },
      ),
    [environmentId, coreId, terminalId, session],
  );
  const renderTitle =
    wrapTitle ??
    ((title: ReactNode) => <h1 className="m-0 min-w-0 truncate text-body">{title}</h1>);
  return (
    <section
      ref={section}
      aria-label={title}
      data-slot="terminal-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col text-fg"
    >
      <div
        className={cn(
          "flex flex-none items-center text-body",
          wrapTitle ? "h-11 gap-1 ps-1.5 pe-2" : "h-8 gap-2 border-b border-line-hair px-3.5",
        )}
      >
        {renderTitle(
          <span
            data-slot="pane-title"
            className={cn(
              "m-0 min-w-0 truncate text-body font-medium",
              !focused && "text-fg-muted",
            )}
          >
            {title}
          </span>,
        )}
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
        {overlay && (
          <div
            data-slot="terminal-overlay"
            className="absolute inset-0 flex flex-col bg-surface-card"
          >
            {overlay}
          </div>
        )}
      </div>
    </section>
  );
}
