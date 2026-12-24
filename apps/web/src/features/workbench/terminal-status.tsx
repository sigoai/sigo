import { useStore } from "@sigo/state/react";

import { Button } from "../../ui/index.ts";
import type { WaitCause } from "./terminal-reconnect.ts";
import type { TerminalSessionState } from "./terminal-session-state.ts";
import type { TerminalSession } from "./terminal-session.ts";

const WAITING: Record<WaitCause, string> = {
  unknown: "Reconnecting…",
  offline: "Computer offline",
  approval: "Waiting for approval on the computer",
};

function linkStatus(
  { link, controlled, restoring }: TerminalSessionState,
  observing: string,
): string | undefined {
  if (link.kind === "stopped" || link.kind === "lost") return undefined;
  if (link.kind === "reconnecting") return WAITING[link.cause];
  if (link.kind === "connecting") return "Connecting…";
  if (link.kind === "paused") return "Paused while this page is hidden";
  if (restoring) return "Restoring control…";
  return controlled ? undefined : observing;
}

function holderNote(state: TerminalSessionState): string | undefined {
  const { holder, justTyped, link, restoring } = state;
  // Who types while this page is away is unknown, and its own lost connection is nobody else.
  if (!holder || restoring || link.kind !== "live") return undefined;
  return justTyped ? `${holder} just typed` : `${holder} has control`;
}

function lostInputNote({ inputCutOff, notSent }: TerminalSessionState): string | undefined {
  if (notSent) return "Typed while disconnected, not sent";
  return inputCutOff ? "Your last input was cut off" : undefined;
}

/** The state of a terminal in its title row: whether it can be typed in, and who does. */
export function TerminalStatus({
  session,
  observing = "Observing",
}: {
  session: TerminalSession;
  /** What to say while another viewer, or nobody, has control. */
  observing?: string | undefined;
}) {
  const link = useStore(session.store, (state) => state.link);
  const status = useStore(session.store, (state) => linkStatus(state, observing));
  const note = useStore(session.store, holderNote);
  const lostInput = useStore(session.store, lostInputNote);
  const retryNow = () => {
    session.retry();
    // The button goes away; the keys belong to the terminal.
    session.focus();
  };
  return (
    <>
      {status && (
        <span role="status" className="flex-none text-label text-fg-muted">
          {status}
        </span>
      )}
      {note && <span className="min-w-0 truncate text-label text-fg-subtle">{note}</span>}
      {link.kind === "reconnecting" && (
        <Button type="button" variant="secondary" size="small" onClick={retryNow}>
          Retry now
        </Button>
      )}
      {lostInput && (
        <span role="status" className="flex-none text-label text-fg-muted">
          {lostInput}
        </span>
      )}
    </>
  );
}
