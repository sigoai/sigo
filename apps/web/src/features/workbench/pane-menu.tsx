import type { SplitSizes } from "@sigo/terminal-engine/bindings";
import type { TerminalReference } from "@sigo/terminals/contract";
import { Ellipsis } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { TerminalLendItem } from "../lending/terminal-lend-menu.tsx";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import type { PanePlace, TabPlace } from "./core-layout.ts";

export interface PaneActions {
  readonly split: (place: PanePlace, direction: "right" | "down", terminal: string | null) => void;
  readonly close: (place: PanePlace) => void;
  /** Settles when the layout has the sizes, or when it does not take them. */
  readonly resize: (place: TabPlace, sizes: SplitSizes) => Promise<void>;
}

export function PaneMenu({
  place,
  terminal,
  reference,
  canSplit,
  busy,
  actions,
}: {
  place: PanePlace;
  terminal: string | null;
  /** The terminal, for what the account knows about it. */
  reference: TerminalReference | null;
  canSplit: boolean;
  busy: boolean;
  actions: PaneActions;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Pane menu" title="Pane menu" className={iconButtonClass}>
        <Ellipsis aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canSplit && (
          <>
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => actions.split(place, "right", terminal)}
            >
              Split right
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => actions.split(place, "down", terminal)}
            >
              Split down
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {reference && <TerminalLendItem reference={reference} />}
        <DropdownMenuItem onSelect={() => actions.close(place)}>Close</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
