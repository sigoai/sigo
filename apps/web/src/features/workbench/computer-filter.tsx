import { ListFilter } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { Computer } from "./computers.ts";

/** Icon button on the Spaces header (decision 0157); its tooltip names the current scope. */
export function ComputerFilter({
  computers,
  filter,
  labelLocal,
  onChange,
}: {
  computers: readonly Computer[];
  /** `"all"` or a computer's environment id. */
  filter: string;
  labelLocal: boolean;
  onChange: (filter: string) => void;
}) {
  const chosen = computers.find(({ environmentId }) => environmentId === filter);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Filter by computer"
        title={
          chosen ? (labelLocal && chosen.local ? "This computer" : chosen.name) : "All computers"
        }
        data-slot="computer-filter"
        className="grid h-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent px-2 text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <ListFilter aria-hidden="true" className="size-3.25" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={chosen ? filter : "all"} onValueChange={onChange}>
          <DropdownMenuRadioItem value="all">All computers</DropdownMenuRadioItem>
          {computers.map(({ environmentId, name, local }) => (
            <DropdownMenuRadioItem key={environmentId} value={environmentId}>
              {labelLocal && local ? "This computer" : name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
