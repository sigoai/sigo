import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { Ellipsis } from "lucide-react";
import { use } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { AccountInboxContext } from "../inbox/account-inbox.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { LendIcon } from "./lend-icon.tsx";
import { useLoanAction } from "./lending-context.ts";

export function useTerminalLoanAction(reference: TerminalReference | null) {
  const inboxes = use(AccountInboxContext)?.inboxes;
  const entry =
    reference &&
    inboxes
      ?.find(({ computer }) => computer.id === reference.environmentId)
      ?.inbox?.entries.find((shown) => sameTerminalReference(shown.reference, reference));
  return useLoanAction(entry ?? undefined);
}

/** The item of a pane menu. Nothing when the terminal has no agent. */
export function TerminalLendItem({ reference }: { readonly reference: TerminalReference }) {
  const action = useTerminalLoanAction(reference);
  if (!action) return null;
  return (
    <>
      <DropdownMenuItem onSelect={action.run}>
        <LendIcon aria-hidden="true" />
        {action.label}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** The menu of a terminal that fills the page, where no pane menu is. */
export function TerminalLendMenu({ reference }: { readonly reference: TerminalReference }) {
  const action = useTerminalLoanAction(reference);
  if (!action) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Terminal menu"
        title="Terminal menu"
        className={iconButtonClass}
      >
        <Ellipsis aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={action.run}>
          <LendIcon aria-hidden="true" />
          {action.label}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
