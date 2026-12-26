import { type AgentAvailabilityVm, SigoLayout, SigoScratch } from "sigo-native";

import { type LendActions, nativeLendActions } from "../../lending/index.ts";
import { nativeSidebarActions, type SidebarActions } from "../../sidebar/sidebar-actions.ts";
import type { AgentPresetId } from "./tab-strip-model.ts";

type InSpace = { readonly spaceId?: string };

export type TabIntent =
  | ({ readonly type: "createTab" } & InSpace)
  | ({ readonly type: "createAgentTab"; readonly preset: AgentPresetId } & InSpace)
  | ({ readonly type: "selectTab"; readonly tabId: string } & InSpace)
  | ({ readonly type: "closeTab"; readonly tabId: string } & InSpace)
  | ({ readonly type: "renameTab"; readonly tabId: string; readonly name: string } & InSpace)
  | ({ readonly type: "moveTab"; readonly tabId: string; readonly index: number } & InSpace)
  | { readonly type: "openWorktreePicker"; readonly mode: "new" | "open" };

/** What the strip does, through the native controllers. Tests and fixtures give their own. */
export interface TabStripActions extends LendActions {
  readonly dispatch: (intent: TabIntent) => Promise<unknown>;
  readonly toggleScratch: () => Promise<unknown>;
  readonly agentAvailability: () => Promise<AgentAvailabilityVm>;
  readonly markAgent: SidebarActions["markAgent"];
}

export const nativeTabStripActions: TabStripActions = {
  ...nativeLendActions,
  dispatch: (intent) => SigoLayout.dispatch(JSON.stringify(intent)),
  toggleScratch: () => SigoScratch.toggle(),
  agentAvailability: () => SigoLayout.agentAvailability(),
  markAgent: nativeSidebarActions.markAgent,
};

export function startIntent(spaceId: string, what: AgentPresetId | "terminal"): TabIntent {
  const inSpace = spaceId ? { spaceId } : {};
  return what === "terminal"
    ? { type: "createTab", ...inSpace }
    : { type: "createAgentTab", preset: what, ...inSpace };
}

/** Starts an agent or a terminal in a tab of its own, as `+` and the page of an empty Space do. */
export function startInSpace(spaceId: string, what: AgentPresetId | "terminal"): void {
  void nativeTabStripActions.dispatch(startIntent(spaceId, what)).catch(() => {
    // Non-fatal when the core is disconnected: the window says so itself.
  });
}
