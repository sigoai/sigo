import type { ReactNode } from "react";

/**
 * One line under what a Bot said: what happened, and the one thing to do about it right after the last word (BotReply
 * board, design decision 0272).
 */
export function BotReplyNote({
  slot,
  action,
  children,
}: {
  readonly slot: string;
  readonly action?:
    | {
        readonly label: string;
        /** Says what it acts on, for a line that has others beside it. */
        readonly name?: string;
        readonly pending?: boolean;
        readonly run: () => void;
      }
    | undefined;
  readonly children: ReactNode;
}) {
  return (
    <p data-slot={slot} className="m-0 max-w-full text-body leading-5 text-pretty text-fg-muted">
      <span role="status">{children}</span>
      {action && (
        <>
          {" "}
          <button
            type="button"
            aria-label={action.name}
            disabled={action.pending}
            aria-busy={action.pending}
            onClick={action.run}
            className="cursor-pointer rounded-row border-0 bg-transparent px-1.5 text-body font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-muted"
          >
            {action.label}
          </button>
        </>
      )}
    </p>
  );
}
