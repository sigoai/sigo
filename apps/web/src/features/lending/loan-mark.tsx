import type { BotAvatar as Avatar } from "@sigo/bots/contract";
import { loanLabel } from "@sigo/commands/lending";
import type { InboxEntry, InboxLoan } from "@sigo/terminals/contract";

import { BotAvatar, Button } from "../../ui/index.ts";
import { useLoanAction } from "./lending-context.ts";

/** The Inbox keeps the tone in the range that the marks have. */
const avatarOf = ({ avatar }: InboxLoan) => avatar as Avatar;

/** The Bot that looks after a terminal, in its row of `Agents`. */
export function LoanMark({ loan }: { readonly loan: InboxLoan }) {
  const label = loanLabel(loan);
  return (
    <span data-slot="loan-mark" title={label} className="flex flex-none">
      <BotAvatar {...avatarOf(loan)} size="xs" className="size-3.5" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** The same in the title row of the terminal, with the way out. */
export function PaneLoan({
  entry,
  loan,
}: {
  readonly entry: InboxEntry;
  readonly loan: InboxLoan;
}) {
  const action = useLoanAction(entry);
  return (
    <span data-slot="pane-loan" className="flex min-w-0 items-center gap-1.5">
      <BotAvatar {...avatarOf(loan)} size="xs" className="size-3.5" />
      <span role="status" className="max-w-48 min-w-0 truncate text-label text-fg-muted">
        {loanLabel(loan)}
      </span>
      {action && (
        <Button type="button" size="small" onClick={action.run}>
          {action.label}
        </Button>
      )}
    </span>
  );
}
