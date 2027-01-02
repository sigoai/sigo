import type { LayoutCommand } from "sigo-native";
import {
  SigoComputers,
  SigoInbox,
  SigoLayout,
  SigoProjection,
  SigoScratch,
  SigoSidebarChrome,
  SigoWebSurface,
  type InboxTargetVm,
  type OperationApprovalSliceVm,
  type TerminalTargetVm,
  type WorktreeStateVm,
} from "sigo-native";

import { signOut } from "../account/index.ts";
import { openInFinder } from "../files/local-file-actions.ts";
import { decideApproval, type OperationApprovalDecision } from "../inbox/index.ts";
import { type LendActions, nativeLendActions } from "../lending/index.ts";
import { type DesktopSettingsSection, openSettings } from "../settings/index.ts";
import { isInFront, spaceIntent, type SpaceRef } from "../shell/space-ref.ts";
import { copyText, openLink, toast, toastFailure } from "../ui/index.ts";
import { runUpdateAction } from "../updater/update-actions.ts";
import type { UpdateAction } from "../updater/update-words.ts";
import {
  openWorktreePicker,
  type WorktreePickerMode,
} from "../workbench/worktree/open-worktree-picker.ts";

export type InboxMark =
  | "read"
  | "pin"
  | "unpin"
  | "unread"
  | "snooze"
  | "unsnooze"
  | "mute"
  | "unmute";

export interface SidebarActions extends LendActions {
  /** Goes to what an Inbox item is about: a terminal, or the page of the Bot that asks. */
  readonly openTarget: (target: InboxTargetVm) => void;
  readonly markAgent: (target: TerminalTargetVm, mark: InboxMark) => void;
  /** Goes to a Space, then runs `next` there. */
  readonly openSpace: (space: SpaceRef, next?: () => void) => void;
  readonly renameSpace: (space: SpaceRef, name: string) => void;
  readonly createSpace: (environmentId: string, machineId?: string) => void;
  readonly createTerminal: (space: SpaceRef) => void;
  readonly toggleScratch: () => void;
  /** Opens the worktree picker on a Space without going there. */
  readonly pickWorktree: (mode: WorktreePickerMode, space: SpaceRef) => void;
  readonly renameAgent: (target: TerminalTargetVm, name: string) => void;
  /** Rejects with what to do when some of them still run. */
  readonly deleteAgents: (agents: readonly TerminalTargetVm[]) => Promise<void>;
  /** Answers an operation that has no terminal to answer it in. */
  readonly decideApproval: (
    request: OperationApprovalSliceVm,
    decision: OperationApprovalDecision,
  ) => void;
  /** Closes the Space with what runs in it. A notice offers the way back for a moment. */
  readonly closeSpace: (space: SpaceRef) => void;
  readonly worktreeState: (space: SpaceRef) => Promise<WorktreeStateVm>;
  readonly removeWorktree: (space: SpaceRef, discardChanges: boolean) => Promise<void>;
  /** Resolves when it is over, also when the machine could not be reached. */
  readonly reconnectMachine: (
    environmentId: string,
    machineId: string,
    name: string,
  ) => Promise<void>;
  readonly removeMachine: (environmentId: string, machineId: string) => Promise<void>;
  readonly openMachine: (environmentId: string, machineId: string, name: string) => void;
  readonly retryComputer: (environmentId: string) => void;
  readonly retryBots: () => void;
  readonly retryInbox: () => void;
  readonly openPage: (tabId: string, route: string, title: string) => void;
  readonly selectPage: (tabId: string) => void;
  /** Opens or folds a Computer, until the person changes it again. */
  readonly setComputerOpen: (environmentId: string, open: boolean) => void;
  /** Opens or folds a Remote machine, until the person changes it again. */
  readonly setMachineOpen: (environmentId: string, machineId: string, open: boolean) => void;
  /** Lists one Computer, until the person goes to a Space of another. */
  readonly showComputer: (environmentId: string) => void;
  readonly showAllComputers: () => void;
  readonly hideBot: (botId: string) => void;
  readonly showHiddenBots: () => void;
  /** Rejects with what to do when the Bot is still there. */
  readonly deleteBot: (environmentId: string, botId: string) => Promise<void>;
  readonly openSettings: (section?: DesktopSettingsSection) => void;
  readonly signOut: () => void;
  readonly runUpdate: (action: UpdateAction) => void;
  readonly openInFinder: (path: string) => void;
  readonly copyPath: (path: string) => void;
  readonly openInBrowser: (url: string) => void;
}

/** For actions on a target, whose error names the reason and the next step. */
function refused(title: string) {
  return (error: unknown) => {
    toast({
      title,
      description: error instanceof Error ? error.message : "Check its Computer and try again.",
      tone: "danger",
    });
  };
}

const spaceFailed = refused("Could not open this Space");
const targetFailed = {
  terminal: refused("Could not open the terminal"),
  botConversation: refused("Could not open the Bot"),
  localTask: refused("Could not open the Task"),
} as const satisfies Readonly<Record<InboxTargetVm["kind"], unknown>>;

function layout(intent: LayoutCommand) {
  return SigoLayout.dispatch(intent);
}

/** Ends agents. One that is gone already counts as deleted. */
async function deleteAgents(agents: readonly TerminalTargetVm[]): Promise<void> {
  const results = await Promise.allSettled(agents.map((target) => SigoInbox.endTerminal(target)));
  const left = results.filter((result) => result.status === "rejected");
  const [first] = left;
  if (!first) return;
  // The reason names the computer and the next step.
  const { reason }: { reason: unknown } = first;
  const why = reason instanceof Error ? reason.message : "Check the computer and try again.";
  throw new Error(
    agents.length === 1 ? why : `${left.length} of ${agents.length} still run. ${why}`,
  );
}

/** What each row of the sidebar does, through the native controllers. */
export const nativeSidebarActions: SidebarActions = {
  ...nativeLendActions,
  openTarget: (target) => void SigoInbox.openEntry(target).catch(targetFailed[target.kind]),
  markAgent: (target, mark) =>
    void SigoInbox.markTerminal(target, mark).catch(refused("Could not save this")),
  decideApproval: (request, decision) => void decideApproval(request, decision),
  openSpace: (space, next) =>
    void layout({ type: "selectSpace", ...spaceIntent(space) }).then((snapshot) => {
      if (isInFront(snapshot, space)) next?.();
      else spaceFailed(null);
    }, spaceFailed),
  renameSpace: (space, name) =>
    void layout({ type: "renameSpace", ...spaceIntent(space), name }).catch(
      refused("Could not rename this Space"),
    ),
  createSpace: (environmentId, machineId) =>
    void layout({
      type: "createSpace",
      environmentId,
      ...(machineId !== undefined && { machineId }),
    }).catch(refused("Could not create a Space")),
  createTerminal: (space) =>
    void layout({ type: "createTab", ...spaceIntent(space) }).catch(
      refused("Could not open a terminal"),
    ),
  toggleScratch: () =>
    void SigoScratch.toggle().catch(toastFailure("Could not open Scratch. Try again.")),
  pickWorktree: openWorktreePicker,
  renameAgent: ({ environmentId, coreId, terminalId }, name) =>
    void layout({
      type: "renameTerminal",
      target: { environmentId, coreId },
      terminalId,
      name,
    }).catch(refused("Could not rename this agent")),
  deleteAgents,
  closeSpace: (space) =>
    void layout({ type: "closeSpace", ...spaceIntent(space) }).catch(
      refused("Could not close this Space"),
    ),
  worktreeState: ({ environmentId, coreId, spaceId }) =>
    SigoLayout.worktreeState(environmentId, coreId, spaceId),
  removeWorktree: ({ environmentId, coreId, spaceId }, discardChanges) =>
    SigoLayout.removeWorktree(environmentId, coreId, spaceId, discardChanges),
  reconnectMachine: (environmentId, machineId, name) =>
    SigoComputers.reconnectMachine(environmentId, machineId).catch(
      refused(`Could not reach ${name}`),
    ),
  removeMachine: (environmentId, machineId) =>
    SigoComputers.removeMachine(environmentId, machineId),
  openMachine: (environmentId, machineId, name) =>
    void layout({ type: "selectRemoteMachine", environmentId, machineId }).catch(
      refused(`Could not open ${name}`),
    ),
  retryComputer: (environmentId) =>
    void SigoComputers.retryComputer(environmentId).catch(() => {
      // The row keeps saying Offline, which is the answer.
    }),
  retryBots: () => SigoProjection.retryBots(),
  retryInbox: () => SigoProjection.retryInbox(),
  openPage: (tabId, route, title) =>
    void SigoWebSurface.openTab(tabId, route, title).catch(
      toastFailure(`Could not open ${title}. Try again.`),
    ),
  selectPage: (tabId) =>
    void SigoWebSurface.selectTab(tabId).catch(
      toastFailure("Could not open this page. Try again."),
    ),
  setComputerOpen: (environmentId, open) => SigoSidebarChrome.setComputerOpen(environmentId, open),
  setMachineOpen: (environmentId, machineId, open) =>
    SigoSidebarChrome.setMachineOpen(environmentId, machineId, open),
  showComputer: (environmentId) => SigoSidebarChrome.showComputer(environmentId),
  showAllComputers: () => SigoSidebarChrome.showAllComputers(),
  hideBot: (botId) => SigoSidebarChrome.hideBot(botId),
  showHiddenBots: () => SigoSidebarChrome.showHiddenBots(),
  deleteBot: (environmentId, botId) => SigoInbox.deleteBot(environmentId, botId),
  openSettings,
  signOut: () => void signOut().catch(toastFailure("Could not sign out. Try again.")),
  runUpdate: (action) => void runUpdateAction(action),
  openInFinder,
  copyPath: (path) => void copyText(path, "the path", "Path copied"),
  openInBrowser: (url) => void openLink(url),
};
