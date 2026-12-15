import { ChevronDown } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { Computer } from "./computers.ts";

// "All computers" dropdown on the right side of the Spaces section header on the MainCards board: options are "All computers" and each computer under the account.
// Selecting one scopes Inbox, Spaces, and Cmd+K to that computer; hidden when signed out (local computer only).

export function ComputerFilter({
  computers,
  filter,
  onChange,
}: {
  computers: readonly Computer[];
  /** `"all"` or a computer's environment id. */
  filter: string;
  onChange: (filter: string) => void;
}) {
  const chosen = computers.find(({ environmentId }) => environmentId === filter);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Filter by computer"
        data-slot="computer-filter"
        className="flex h-5.5 max-w-32 flex-none cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent px-1.5 text-caption text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <span className="min-w-0 truncate">{chosen?.name ?? "All computers"}</span>
        <ChevronDown aria-hidden="true" className="size-2.5 flex-none" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={chosen ? filter : "all"} onValueChange={onChange}>
          <DropdownMenuRadioItem value="all">All computers</DropdownMenuRadioItem>
          {computers.map(({ environmentId, name }) => (
            <DropdownMenuRadioItem key={environmentId} value={environmentId}>
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
