import type { AttemptWait, CoreTerminalRef } from "@sigo/bots/contract";

import { Button } from "../../ui/index.ts";

/** The Tasks whose agent stands still although nobody has to decide anything, and what ends the wait. */
export function BotAttemptWaits({
  waits,
  hasTerminal,
  onOpenTerminal,
}: {
  readonly waits: readonly AttemptWait[];
  readonly hasTerminal: (terminal: CoreTerminalRef) => boolean;
  readonly onOpenTerminal: (terminal: CoreTerminalRef) => void;
}) {
  if (waits.length === 0) return null;
  return (
    <ul
      aria-label="Waiting to go on"
      className="m-0 box-border flex w-full max-w-160 list-none flex-col gap-3 p-3.5 text-body text-fg"
    >
      {waits.map(({ key, taskTitle, state, until, terminal }) => (
        <li key={key} className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="min-w-0 wrap-anywhere">{taskTitle}</span>
            <span className="text-label text-fg-muted">{`${state} \u00b7 ${until}`}</span>
          </span>
          {terminal && hasTerminal(terminal) && (
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => onOpenTerminal(terminal)}
            >
              Open terminal
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
