import { Clipboard, openUrl } from "nsh";
import {
  SigoAccount,
  SigoComputers,
  SigoInbox,
  SigoLayout,
  SigoScratch,
  SigoSidebarChrome,
  SigoWebSurface,
  type InboxTargetVm,
  type TerminalTargetVm,
} from "sigo-native";

import { openInFinder } from "../files/local-file-actions.ts";
import { type DesktopSettingsSection, openSettings } from "../settings/index.ts";
import { isInFront, spaceIntent, type SpaceRef } from "../shell/space-ref.ts";
import { toast } from "../ui/index.ts";
import {
  openWorktreePicker,
  type WorktreePickerMode,
} from "../workbench/worktree/open-worktree-picker.ts";

export type InboxMark = "pin" | "unpin" | "unread" | "snooze" | "unsnooze" | "mute" | "unmute";

export interface SidebarActions {
  readonly openHome: () => void;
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
  readonly openMachine: (environmentId: string, machineId: string, name: string) => void;
  readonly retryComputer: (environmentId: string) => void;
  readonly openPage: (tabId: string, route: string, title: string) => void;
  readonly selectPage: (tabId: string) => void;
  /** Opens or folds a Computer, until the person changes it again. */
  readonly setComputerOpen: (environmentId: string, open: boolean) => void;
  readonly hideBot: (botId: string) => void;
  readonly showHiddenBots: () => void;
  readonly openSettings: (section?: DesktopSettingsSection) => void;
  readonly signOut: () => void;
  readonly openInFinder: (path: string) => void;
  readonly copyPath: (path: string) => void;
  readonly openInBrowser: (url: string) => void;
}

function failed(title: string) {
  return () => {
    toast({ title, tone: "danger" });
  };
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
const targetFailed: Readonly<Record<InboxTargetVm["kind"], () => void>> = {
  terminal: failed("Could not open the terminal. Check its Computer and try again."),
  botTask: failed("Could not open the Bot. Check its Computer and try again."),
};

function layout(intent: Readonly<Record<string, unknown>>) {
  return SigoLayout.dispatch(JSON.stringify(intent));
}

/** What each row of the sidebar does, through the native controllers. */
export const nativeSidebarActions: SidebarActions = {
  openHome: () => void SigoWebSurface.showHome().catch(failed("Could not open Home. Try again.")),
  openTarget: (target) => void SigoInbox.openEntry(target).catch(targetFailed[target.kind]),
  markAgent: (target, mark) =>
    void SigoInbox.markTerminal(target, mark).catch(
      failed("Could not save this. Check the Computer and try again."),
    ),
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
    void SigoScratch.toggle().catch(failed("Could not open Scratch. Try again.")),
  pickWorktree: openWorktreePicker,
  openMachine: (environmentId, machineId, name) =>
    void layout({ type: "selectRemoteMachine", environmentId, machineId }).catch(
      refused(`Could not open ${name}`),
    ),
  retryComputer: (environmentId) =>
    void SigoComputers.retryComputer(environmentId).catch(() => {
      // The row keeps saying Offline, which is the answer.
    }),
  openPage: (tabId, route, title) =>
    void SigoWebSurface.openTab(tabId, route, title).catch(
      failed(`Could not open ${title}. Try again.`),
    ),
  selectPage: (tabId) =>
    void SigoWebSurface.selectTab(tabId).catch(failed("Could not open this page. Try again.")),
  setComputerOpen: (environmentId, open) => SigoSidebarChrome.setComputerOpen(environmentId, open),
  hideBot: (botId) => SigoSidebarChrome.hideBot(botId),
  showHiddenBots: () => SigoSidebarChrome.showHiddenBots(),
  openSettings,
  signOut: () => void SigoAccount.signOut().catch(failed("Could not sign out. Try again.")),
  openInFinder,
  copyPath: (path) => void Clipboard.writeText(path).then(() => toast({ title: "Path copied" })),
  openInBrowser: (url) => void openUrl(url),
};
