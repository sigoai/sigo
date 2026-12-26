import type { AttemptWait } from "@sigo/bots/contract";

/** The Tasks whose agent waits without needing anybody: for a place on the computer, or for its limit. */
export function BotAttemptWaits({ waits }: { readonly waits: readonly AttemptWait[] }) {
  if (waits.length === 0) return null;
  return (
    <ul
      aria-label="Waiting to go on"
      className="m-0 box-border flex w-full max-w-160 list-none flex-col gap-2 p-3.5 text-body text-fg"
    >
      {waits.map(({ key, taskTitle, state, until }) => (
        <li key={key} className="flex min-w-0 flex-col">
          <span className="min-w-0 wrap-anywhere">{taskTitle}</span>
          <span className="text-label text-fg-muted">{`${state} \u00b7 ${until}`}</span>
        </li>
      ))}
    </ul>
  );
}
