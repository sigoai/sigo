import type { Point, ViewRef } from "nsh";
import type { ScratchSnapshot, SidebarSpacesSliceVm } from "sigo-native";

import { askOnce, type DesktopMenuEntry, popupMenu, toast } from "../ui/index.ts";
import { deleteQuestion, removeMachineQuestion, removeWorktreeQuestion } from "./end-questions.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgentGroup } from "./sidebar-agent-groups.ts";
import {
  agentGroupMenu,
  agentMenu,
  agentsMenu,
  computerMenu,
  createInSpaceMenu,
  createPlaceMenu,
  machineMenu,
  spaceMenu,
} from "./sidebar-menus.ts";
import type { SidebarAgentTarget, SidebarRow, SidebarRowTarget } from "./sidebar-row.ts";

type SpaceTarget = Extract<SidebarRowTarget, { kind: "space" }>;

export interface RowMenusOptions {
  readonly actions: SidebarActions;
  readonly nowMs: () => number;
  readonly spaces: () => SidebarSpacesSliceVm;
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

  /** A layout is edited while it is in front, so a Space of another computer opens first. */
  const inFront = ({ computer, space }: SpaceTarget, run: () => void) => {
    if (computer.environmentId === options.spaces().activeEnvironmentId) run();
    else actions.openSpace(space.spaceId, run);
  };

  const rename = ({ target }: SidebarRow, name: string) => {
    if (target.kind === "space") {
      inFront(target, () => actions.renameSpace(target.space.spaceId, name));
    }
    if (target.kind === "agent") actions.renameAgent(target.agent.terminalId, name);
  };

  const removeWorktree = async (target: SpaceTarget) => {
    const { spaceId, displayName, terminals } = target.space;
    try {
      const state = await actions.worktreeState(spaceId);
      if (!state.removable) {
        toast({ tone: "danger", title: "Could not remove it", description: state.reason });
        return;
      }
      askOnce(
        removeWorktreeQuestion(
          {
            name: displayName,
            path: state.path,
            branch: state.branch,
            changedFiles: state.changedFiles,
            terminals: terminals.length,
          },
          () => actions.removeWorktree(spaceId, state.changedFiles > 0),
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
    askOnce(deleteQuestion(agents, () => actions.deleteAgents(agents.map(({ target }) => target))));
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

  const context = (row: SidebarRow, at?: Point, view: ViewRef | null = null) => {
    const { target } = row;
    const onRename = () => options.onRename(row.key);
    switch (target.kind) {
      case "agent": {
        const { agent } = target;
        const onDelete = () => remove([row]);
        show("sidebar-agent", agentMenu(agent, actions, { onRename, onDelete }), at);
        return;
      }
      case "bot": {
        const { botId } = target.bot;
        show(
          "sidebar-bot",
          [
            { id: "new-bot", label: "New Bot", icon: "plus", onSelect: options.onNewBot },
            {
              id: "hide-from-sidebar",
              label: "Hide from sidebar",
              icon: "eye",
              onSelect: () => actions.hideBot(botId),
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
            nowMs: options.nowMs(),
            onRename,
            onIcon: row.space && view ? () => options.onPickIcon(row, view) : null,
            onClose: () => inFront(target, () => actions.closeSpace(target.space.spaceId)),
            onRemoveWorktree: () => inFront(target, () => void removeWorktree(target)),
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
    const { computers, activeEnvironmentId } = options.spaces();
    const inUse =
      computers.find((computer) => computer.environmentId === activeEnvironmentId) ??
      computers.find((computer) => computer.isSelf);
    show("sidebar-create-place", createPlaceMenu(inUse, actions));
  };

  const group = (of: SidebarAgentGroup, at: Point) =>
    show(
      "sidebar-agent-group",
      agentGroupMenu(of, actions, (agents: readonly SidebarAgentTarget[]) => {
        const named = agents.map(({ entry }) => ({ name: entry?.title ?? "", working: false }));
        askOnce(deleteQuestion(named, () => actions.deleteAgents(agents)));
      }),
      at,
    );

  return { context, several, remove, add, addPlace, group, rename };
}
