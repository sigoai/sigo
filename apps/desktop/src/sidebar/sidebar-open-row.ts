import type {
  ComputerGroupSliceVm,
  SidebarInboxSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { toast } from "../ui/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import { unseenResultOf } from "./sidebar-bot-rows.ts";
import type { SidebarAgentTarget, SidebarRow } from "./sidebar-row.ts";
import { resolveComputerUpdate } from "./spaces-model.ts";

export interface RowOpenerOptions {
  readonly actions: SidebarActions;
  readonly spaces: () => SidebarSpacesSliceVm;
  readonly inbox: () => SidebarInboxSliceVm | undefined;
  readonly onRetry: (computer: ComputerGroupSliceVm) => void;
  readonly onFold: (row: SidebarRow, open: boolean) => void;
  readonly onMenu: (row: SidebarRow) => void;
}

function isOffline(place: string, description: string): void {
  toast({ title: `${place} is offline`, description, tone: "danger" });
}

/** What a click on each row of the sidebar opens, or says when it cannot. */
export function createRowOpener(options: RowOpenerOptions) {
  const { actions, spaces, inbox, onRetry, onFold, onMenu } = options;

  const openAgent = (row: SidebarRow, { target, request }: SidebarAgentTarget) => {
    // What waits there cannot be decided from here (SIGO-1216).
    if (row.off && row.state === "needs") {
      const computer = spaces().computers.find(
        ({ environmentId }) => environmentId === target.environmentId,
      );
      isOffline(
        computer?.name ?? "Its computer",
        "Answer on that computer, or connect it and try again.",
      );
      return;
    }
    if (request) onMenu(row);
    else actions.openTarget(target);
  };

  const openSpace = (computer: ComputerGroupSliceVm, space: SidebarSpaceSliceVm) => {
    const update = resolveComputerUpdate(computer);
    if (update) {
      toast({
        title: `Can't open ${space.displayName}`,
        description: `${update.detail}, then try again.`,
        tone: "danger",
      });
    } else if (!computer.online || !space.online) {
      const place = (computer.online && space.machineName) || computer.name;
      isOffline(place, "Check that it is on and connected, then try again.");
    } else actions.openSpace(space);
  };

  return (row: SidebarRow) => {
    const { target } = row;
    switch (target.kind) {
      case "bot": {
        const { bot } = target;
        const result = unseenResultOf(bot, inbox()?.entries ?? []);
        if (result) actions.openTarget(result);
        else actions.openPage(`bot:${bot.botId}`, bot.route, bot.name);
        return;
      }
      case "agent":
        openAgent(row, target.agent);
        return;
      case "machine":
        // Nothing to go to while it cannot be reached, so a click says what can be done.
        if (target.machine.online) {
          actions.openMachine(target.machine.environmentId, target.machine.id, target.machine.name);
        } else onMenu(row);
        return;
      case "computer":
        // Trying again cannot help while this app is the old one, so the row goes to its update.
        if (resolveComputerUpdate(target.computer)?.side === "app") {
          actions.openSettings("general");
          return;
        }
        onRetry(target.computer);
        onFold(row, row.expanded !== true);
        return;
      case "space":
        openSpace(target.computer, target.space);
    }
  };
}

/**
 * Whether a click only brings something to the front. That happens when the button goes down, so
 * nobody waits for their own finger; going back is one more click. What folds, opens a menu or says
 * why it cannot be opened waits for the release, as other buttons do.
 */
export function opensOnPressDown({ target, off, state }: SidebarRow): boolean {
  switch (target.kind) {
    case "bot":
      return true;
    case "space":
      return !off && resolveComputerUpdate(target.computer) === null;
    case "agent":
      return !target.agent.request && !(off && state === "needs");
    default:
      return false;
  }
}
