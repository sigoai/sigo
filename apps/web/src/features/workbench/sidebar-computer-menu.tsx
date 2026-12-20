import { useNavigate } from "@tanstack/react-router";
import { ChevronsDown, ChevronsUp, LaptopMinimal, ListFilter, Plus, Settings2 } from "lucide-react";

import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "../../ui/index.ts";
import { useSettingsLink } from "../settings/use-settings-link.ts";
import type { Computer, ComputerStatus } from "./computers.ts";
import { useWorkbench } from "./workbench-context.ts";

// Right-click menu of a sidebar computer row (DeskSidebarMenus board, decision 0160): the computer's own actions, then
// where to read more about it. Rows that can't be used stay, with a note giving the reason.

/** The sidebar's Spaces filter, offered only while it applies (signed in). */
export interface ComputerRowFilter {
  /** The filter already shows only this computer. */
  only: boolean;
  /** `"all"` or a computer's environment id. */
  onChange: (filter: string) => void;
}

/** Why a computer takes no Space edits right now; `undefined` while it's online. */
export function computerStatusNote(status: ComputerStatus): string | undefined {
  if (status === "online") return undefined;
  return status === "approval" ? "Waiting for approval" : "Offline";
}

interface ComputerRowMenuProps {
  computer: Computer;
  /** The row is expanded, so the toggle row reads Collapse. */
  open: boolean;
  /** Why New Space can't be used; `undefined` when it can. */
  newSpaceNote: string | undefined;
  filter: ComputerRowFilter | undefined;
  onAddSpace: () => void;
  onToggle: () => void;
}

export function ComputerRowMenu(props: ComputerRowMenuProps) {
  return (
    <ContextMenuContent aria-label={props.computer.name}>
      <ComputerRowItems {...props} />
    </ContextMenuContent>
  );
}

/** Mounted only while the menu is open, so closed rows keep no router or settings subscriptions. */
function ComputerRowItems({
  computer,
  open,
  newSpaceNote,
  filter,
  onAddSpace,
  onToggle,
}: ComputerRowMenuProps) {
  const { host, localEnvironmentId } = useWorkbench();
  const navigate = useNavigate();
  const generalSettings = useSettingsLink("general");
  // Desktop lists My computers under Settings > Account and devices; the browser has it as its home page.
  const accountSettings = useSettingsLink("account");
  const thisComputer = computer.environmentId === localEnvironmentId;
  function showInMyComputers() {
    if (host) void navigate(accountSettings);
    else void navigate({ to: "/", search: {} });
  }
  return (
    <>
      <ContextMenuItem disabled={newSpaceNote !== undefined} onSelect={onAddSpace}>
        <Plus aria-hidden="true" />
        New Space
        {newSpaceNote && <ContextMenuShortcut>{newSpaceNote}</ContextMenuShortcut>}
      </ContextMenuItem>
      {filter && (
        <ContextMenuItem
          onSelect={() => filter.onChange(filter.only ? "all" : computer.environmentId)}
        >
          <ListFilter aria-hidden="true" />
          {filter.only ? "Show all computers" : "Show only this computer"}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={onToggle}>
        {open ? <ChevronsUp aria-hidden="true" /> : <ChevronsDown aria-hidden="true" />}
        {open ? "Collapse" : "Expand"}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {thisComputer ? (
        <ContextMenuItem onSelect={() => void navigate(generalSettings)}>
          <Settings2 aria-hidden="true" />
          Computer settings…
        </ContextMenuItem>
      ) : (
        <ContextMenuItem onSelect={showInMyComputers}>
          <LaptopMinimal aria-hidden="true" />
          Show in My computers
        </ContextMenuItem>
      )}
    </>
  );
}
