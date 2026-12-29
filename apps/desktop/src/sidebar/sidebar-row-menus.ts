import type { Point, ViewRef } from "nsh";
import type {
  ScratchSnapshot,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
  TerminalTargetVm,
} from "sigo-native";

import { askOnce, type DesktopMenuEntry, menuLabel, popupMenu, toast } from "../ui/index.ts";
import {
  deleteBotQuestion,
  deleteQuestion,
  removeMachineQuestion,
  removeWorktreeQuestion,
} from "./end-questions.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentGroup, SidebarSort } from "./sidebar-agent-groups.ts";
import {
  agentGroupMenu,
  agentMenu,
  agentsMenu,
  groupByMenu,
  requestMenu,
} from "./sidebar-agent-menus.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import { canFilterComputers, computerFilterMenu } from "./sidebar-filter.ts";
import {
  computerMenu,
  createInSpaceMenu,
  createPlaceMenu,
  machineMenu,
  spaceMenu,
} from "./sidebar-menus.ts";
import { canDelete, type SidebarAgentTarget, type SidebarRow } from "./sidebar-row.ts";

export interface RowMenusOptions {
  readonly actions: SidebarActions;
  readonly nowMs: () => number;
  readonly spaces: () => SidebarSpacesSliceVm;
  /** Those on every computer, listed or not. */
  readonly agents: () => readonly SidebarAgent[];
  readonly bots: () => { readonly signedIn: boolean; readonly hidden: number };
  readonly scratch: () => ScratchSnapshot | undefined;
  /** Empty while signed out. */
  readonly serviceOrigin: () => string;
  readonly onNewBot: () => void;
  readonly onOpenNewTerminal: () => void;
  readonly onRename: (key: string) => void;
  readonly onPickIcon: (row: SidebarRow, anchor: ViewRef) => void;
  /** A machine is being reached again, or no longer. */
  readonly onReconnecting: (key: string, busy: boolean) => void;
  readonly skipNativePopup: boolean;
}

/** The terminals of the agents that can be deleted. A task goes with its Bot. */
function terminalsOf(agents: readonly SidebarAgentTarget[]): readonly TerminalTargetVm[] {
  return agents
    .filter(canDelete)
    .flatMap(({ target }) => (target.kind === "terminal" ? [target] : []));
}

/** The menus of the sidebar (`DeskSidebarMenus.dc.html`), and what their rows ask and do. */
export function createRowMenus(options: RowMenusOptions) {
  const { actions } = options;

  const show = (menuId: string, items: readonly DesktopMenuEntry[], at?: Point) => {
    if (items.length === 0) return;
    void popupMenu(items, {
      menuId,
      ...(at && { at }),
      ...(options.skipNativePopup && { skipNativePopup: true }),
    });
  };

  const rename = ({ target }: SidebarRow, name: string) => {
    if (target.kind === "space") actions.renameSpace(target.space, name);
    if (target.kind === "agent" && target.agent.target.kind === "terminal") {
      actions.renameAgent(target.agent.target, name);
    }
  };

  const removeWorktree = async (space: SidebarSpaceSliceVm) => {
    try {
      const state = await actions.worktreeState(space);
      if (!state.removable) {
        toast({ tone: "danger", title: "Could not remove it", description: state.reason });
        return;
      }
      askOnce(
        removeWorktreeQuestion(
          {
            name: space.displayName,
            path: state.path,
            branch: state.branch,
            changedFiles: state.changedFiles,
            terminals: space.terminals.length,
          },
          () => actions.removeWorktree(space, state.changedFiles > 0),
        ),
      );
    } catch {
      toast({ tone: "danger", title: "Could not read this worktree. Try again." });
    }
  };

  /** Asks once, then deletes the agents of `rows`. */
  const remove = (rows: readonly SidebarRow[]) => {
    const agents = rows.flatMap(({ target, name, state }) =>
      target.kind === "agent" ? { target: target.agent, name, working: state === "working" } : [],
    );
    if (agents.length === 0) return;
    const targets = agents.map(({ target }) => target);
    askOnce(deleteQuestion(agents, () => actions.deleteAgents(terminalsOf(targets))));
  };

  /** The menu of several selected agents. */
  const several = (rows: readonly SidebarRow[], at?: Point) => {
    const agents = rows.flatMap(({ target }) => (target.kind === "agent" ? target.agent : []));
    show(
      "sidebar-agents",
      agentsMenu(agents, actions, () => remove(rows)),
      at,
    );
  };

  /** Menu of the Bots label, the only way back for hidden Bots. */
  const bots = (at: Point) => {
    const { signedIn, hidden } = options.bots();
    if (!signedIn) return;
    show(
      "sidebar-bots",
      [
        { id: "new-bot", label: "New Bot", icon: "plus", onSelect: options.onNewBot },
        hidden > 0 && {
          id: "show-hidden-bots",
          label: "Show hidden Bots",
          icon: "eye",
          onSelect: actions.showHiddenBots,
        },
      ],
      at,
    );
  };

  const context = (row: SidebarRow, at?: Point, view: ViewRef | null = null) => {
    const { target } = row;
    const onRename = () => options.onRename(row.key);
    switch (target.kind) {
      case "agent": {
        const { agent } = target;
        if (agent.request) {
          show("sidebar-request", requestMenu(agent.request, actions), at);
          return;
        }
        const onDelete = () => remove([row]);
        show("sidebar-agent", agentMenu(agent, actions, { onRename, onDelete }), at);
        return;
      }
      case "bot": {
        const { botId, environmentId, name, offlineComputerName } = target.bot;
        const offline = offlineComputerName !== null;
        show(
          "sidebar-bot",
          [
            { id: "new-bot", label: "New Bot", icon: "plus", onSelect: options.onNewBot },
            {
              id: "hide-from-sidebar",
              label: "Hide from sidebar",
              icon: "eye-off",
              onSelect: () => actions.hideBot(botId),
            },
            { type: "separator" },
            {
              id: "bot-delete",
              label: menuLabel("Delete…", offline ? "Offline" : null),
              icon: "trash-2",
              destructive: true,
              disabled: offline,
              onSelect: () =>
                askOnce(deleteBotQuestion(name, () => actions.deleteBot(environmentId, botId))),
            },
          ],
          at,
        );
        return;
      }
      case "computer":
        show(
          "sidebar-computer",
          computerMenu(target, actions, {
            serviceOrigin: options.serviceOrigin(),
            nowMs: options.nowMs(),
            shownAlone: canFilterComputers(options.spaces())
              ? options.spaces().shownEnvironmentId === target.computer.environmentId
              : null,
          }),
          at,
        );
        return;
      case "machine": {
        const { environmentId, id, name } = target.machine;
        const onReconnect = () => {
          options.onReconnecting(row.key, true);
          void actions
            .reconnectMachine(environmentId, id, name)
            .finally(() => options.onReconnecting(row.key, false));
        };
        const onRemove = () =>
          askOnce(removeMachineQuestion(name, () => actions.removeMachine(environmentId, id)));
        show(
          "sidebar-machine",
          machineMenu(target, actions, { nowMs: options.nowMs(), onReconnect, onRemove }),
          at,
        );
        return;
      }
      case "space":
        show(
          "sidebar-space",
          spaceMenu(target, actions, {
            onRename,
            onIcon: row.space && view ? () => options.onPickIcon(row, view) : null,
            onClose: () => actions.closeSpace(target.space),
            onRemoveWorktree: () => void removeWorktree(target.space),
          }),
          at,
        );
        return;
      default:
    }
  };

  /** The `+` at the end of a row. */
  const add = ({ target }: SidebarRow) => {
    if (target.kind === "computer") actions.createSpace(target.computer.environmentId);
    if (target.kind === "machine") {
      actions.createSpace(target.machine.environmentId, target.machine.id);
    }
    if (target.kind === "space") {
      show(
        "sidebar-create",
        createInSpaceMenu(target, actions, {
          scratch: options.scratch(),
          onOpenNewTerminal: options.onOpenNewTerminal,
        }),
      );
    }
  };

  /** The `+` of Spaces. */
  const addPlace = () => {
    const { computers, activeEnvironmentId, shownEnvironmentId } = options.spaces();
    const listed = shownEnvironmentId ?? activeEnvironmentId;
    const inUse =
      computers.find((computer) => computer.environmentId === listed) ??
      computers.find((computer) => computer.isSelf);
    show("sidebar-create-place", createPlaceMenu(inUse, actions));
  };

  /** The filter button at the end of Spaces. */
  const filter = () =>
    show(
      "sidebar-computer-filter",
      computerFilterMenu(options.spaces(), options.agents(), actions),
    );

  const group = (of: SidebarAgentGroup, at: Point) =>
    show(
      "sidebar-agent-group",
      agentGroupMenu(of, actions, (agents) => {
        const named = agents.map(({ entry }) => ({ name: entry?.title ?? "", working: false }));
        askOnce(deleteQuestion(named, () => actions.deleteAgents(terminalsOf(agents))));
      }),
      at,
    );

  /** The button at the end of `Agents`. */
  const groupBy = (sort: SidebarSort, onPick: (sort: SidebarSort) => void) =>
    show("sidebar-group-by", groupByMenu(sort, onPick));

  return { context, several, remove, add, addPlace, filter, bots, group, groupBy, rename };
}
