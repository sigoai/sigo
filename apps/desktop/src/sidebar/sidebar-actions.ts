import { Clipboard, openUrl } from "nsh";
import {
  SigoAccount,
  SigoComputers,
  SigoInbox,
  SigoLayout,
  SigoProjection,
  SigoScratch,
  SigoShell,
  SigoWebSurface,
  type SidebarBotsSliceVm,
} from "sigo-native";

import { type DesktopSettingsSection, openSettings } from "../settings/index.ts";
import { toast } from "../ui/index.ts";
import {
  openWorktreePicker,
  type WorktreePickerMode,
} from "../workbench/worktree/open-worktree-picker.ts";
import { BOT_CORE_PREFIX } from "./sidebar-row.ts";

export type InboxMark = "pin" | "unpin" | "unread" | "snooze" | "unsnooze" | "mute" | "unmute";

export interface SidebarActions {
  readonly openHome: () => void;
  readonly openAgent: (coreId: string, terminalId: string) => void;
  readonly markAgent: (coreId: string, terminalId: string, mark: InboxMark) => void;
  /** Goes to a Space, then runs `next` there. */
  readonly openSpace: (spaceId: string, next?: () => void) => void;
  readonly renameSpace: (spaceId: string, name: string) => void;
  readonly createSpace: (environmentId: string, machineId?: string) => void;
  readonly createTerminal: (spaceId: string) => void;
  readonly toggleScratch: () => void;
  /** Opens the worktree picker on a Space without going there. */
  readonly pickWorktree: (mode: WorktreePickerMode, spaceId: string) => void;
  readonly openMachine: (environmentId: string, machineId: string, name: string) => void;
  readonly retryComputer: (environmentId: string) => void;
  readonly openPage: (tabId: string, route: string, title: string) => void;
  readonly selectPage: (tabId: string) => void;
  readonly hideBot: (botId: string) => void;
  readonly openSettings: (section?: DesktopSettingsSection) => void;
  readonly signOut: () => void;
  readonly revealInFinder: (path: string) => void;
  readonly copyPath: (path: string) => void;
  readonly openInBrowser: (url: string) => void;
}

function failed(title: string) {
  return () => {
    toast({ title, tone: "danger" });
  };
}

const spaceFailed = failed("Could not open this Space. Check its Computer and try again.");
const agentFailed = failed("Could not open the terminal. Check its Computer and try again.");

function layout(intent: Readonly<Record<string, unknown>>) {
  return SigoLayout.dispatch(JSON.stringify(intent));
}

/** What each row of the sidebar does, through the native controllers. */
export const nativeSidebarActions: SidebarActions = {
  openHome: () => void SigoWebSurface.showHome().catch(failed("Could not open Home. Try again.")),
  openAgent: (coreId, terminalId) =>
    void SigoInbox.openEntry(coreId, terminalId).catch(agentFailed),
  markAgent: (coreId, terminalId, mark) =>
    void SigoInbox.markEntry(coreId, terminalId, mark).catch(
      failed("Could not save this. Check the Computer and try again."),
    ),
  openSpace: (spaceId, next) =>
    void layout({ type: "selectSpace", spaceId }).then((snapshot) => {
      if (snapshot.connected && snapshot.activeSpaceId === spaceId) next?.();
      else spaceFailed();
    }, spaceFailed),
  renameSpace: (spaceId, name) =>
    void layout({ type: "renameSpace", spaceId, name }).catch(
      failed("Could not rename this Space. Try again."),
    ),
  createSpace: (environmentId, machineId) =>
    void layout({
      type: "createSpace",
      environmentId,
      ...(machineId !== undefined && { machineId }),
    }).catch(failed("Could not create a Space. Check the Computer and try again.")),
  createTerminal: (spaceId) =>
    void layout({ type: "createTab", spaceId }).catch(
      failed("Could not open a terminal. Check the Computer and try again."),
    ),
  toggleScratch: () =>
    void SigoScratch.toggle().catch(failed("Could not open Scratch. Try again.")),
  pickWorktree: openWorktreePicker,
  openMachine: (environmentId, machineId, name) =>
    void layout({ type: "selectRemoteMachine", environmentId, machineId }).catch(() => {
      toast({
        tone: "danger",
        title: `Could not open ${name}`,
        description: "Check the remote machine connection, then select it again.",
      });
    }),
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
  hideBot: (botId) => SigoProjection.hideBotFromSidebar(botId),
  openSettings,
  signOut: () => void SigoAccount.signOut().catch(failed("Could not sign out. Try again.")),
  revealInFinder: (path) =>
    void SigoShell.dispatch(JSON.stringify({ type: "revealInFinder", path })).catch(
      failed("Could not open this folder in Finder."),
    ),
  copyPath: (path) => void Clipboard.writeText(path).then(() => toast({ title: "Path copied" })),
  openInBrowser: (url) => void openUrl(url),
};

/** Goes to what an Inbox entry is about: its terminal, or the page of the Bot that asks. */
export function openInboxEntry(
  actions: Pick<SidebarActions, "openAgent" | "openPage">,
  entry: { readonly coreId: string; readonly terminalId: string },
  bots: SidebarBotsSliceVm | undefined,
): void {
  if (!entry.coreId.startsWith(BOT_CORE_PREFIX)) {
    actions.openAgent(entry.coreId, entry.terminalId);
    return;
  }
  const id = entry.coreId.slice(BOT_CORE_PREFIX.length);
  const all = [...(bots?.activeBots ?? []), ...(bots?.pausedBots ?? [])];
  const bot = all.find((candidate) => candidate.botId === id);
  if (bot) actions.openPage(entry.coreId, bot.route, bot.name);
}
