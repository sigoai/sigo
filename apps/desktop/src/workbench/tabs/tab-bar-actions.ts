import type { Accessor } from "nsh";
import { type AgentAvailabilityVm, SigoLayout, SigoScratch } from "sigo-native";

import type { PaneDragPayload } from "../drag/index.ts";
import type { AgentPresetId, CreateMenuActions } from "./tab-bar-model.ts";

export interface TabBarActionOverrides {
  readonly onSelectTab?: (tabId: string) => void;
  readonly onCloseTab?: (tabId: string) => void;
  readonly onRenameTab?: (tabId: string, nextName: string) => Promise<void> | void;
  readonly onMoveTab?: (tabId: string, index: number) => void;
  readonly onCreateTerminal?: () => void;
  readonly onToggleScratch?: () => void;
  readonly onCreateAgent?: (preset: AgentPresetId) => void;
  readonly onCreateSpace?: () => void;
  readonly onNewWorktree?: () => void;
  readonly onOpenWorktree?: () => void;
  readonly onDropPaneToTab?: (payload: PaneDragPayload, targetTabId: string) => void;
  readonly onDetachPaneToNewTab?: (payload: PaneDragPayload) => void;
  readonly getAgentAvailability?: () => Promise<AgentAvailabilityVm>;
}

type CreateMenuActionHandlers = Omit<
  CreateMenuActions,
  "availability" | "scratch" | "onOpenNewTerminal"
>;

/** Runs each Create menu item through its override, or the native controller that owns it. */
export function createMenuActionHandlers(
  actions: TabBarActionOverrides | undefined,
  spaceId: Accessor<string>,
): CreateMenuActionHandlers {
  return {
    onCreateTerminal: () => {
      if (actions?.onCreateTerminal) {
        actions.onCreateTerminal();
        return;
      }
      void SigoLayout.dispatch(
        JSON.stringify({
          type: "createTab",
          ...(spaceId() ? { spaceId: spaceId() } : {}),
        }),
      ).catch(() => {
        // Non-fatal when local core is disconnected.
      });
    },
    onToggleScratch: () => {
      if (actions?.onToggleScratch) {
        actions.onToggleScratch();
        return;
      }
      void SigoScratch.toggle().catch(() => {
        // Non-fatal when local core is disconnected.
      });
    },
    onCreateAgent: (preset) => {
      if (actions?.onCreateAgent) {
        actions.onCreateAgent(preset);
        return;
      }
      void SigoLayout.dispatch(JSON.stringify({ type: "createAgentTab", preset })).catch(() => {
        // Non-fatal when local core is disconnected.
      });
    },
    onCreateSpace: () => {
      if (actions?.onCreateSpace) {
        actions.onCreateSpace();
        return;
      }
      void SigoLayout.dispatch(JSON.stringify({ type: "createSpace" })).catch(() => {
        // Non-fatal when local core is disconnected.
      });
    },
    onNewWorktree: () => {
      if (actions?.onNewWorktree) {
        actions.onNewWorktree();
        return;
      }
      void SigoLayout.dispatch(JSON.stringify({ type: "openWorktreePicker", mode: "new" })).catch(
        () => {
          // Non-fatal when local core is disconnected.
        },
      );
    },
    onOpenWorktree: () => {
      if (actions?.onOpenWorktree) {
        actions.onOpenWorktree();
        return;
      }
      void SigoLayout.dispatch(JSON.stringify({ type: "openWorktreePicker", mode: "open" })).catch(
        () => {
          // Non-fatal when local core is disconnected.
        },
      );
    },
  };
}
