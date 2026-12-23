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
  type WorktreeStateVm,
} from "sigo-native";

import { type DesktopSettingsSection, openSettings } from "../settings/index.ts";
import { toast } from "../ui/index.ts";
import { BOT_CORE_PREFIX } from "./sidebar-row.ts";

export type InboxMark =
  | "read"
  | "pin"
  | "unpin"
  | "unread"
  | "snooze"
  | "unsnooze"
  | "mute"
  | "unmute";

export interface TerminalOfCore {
  readonly coreId: string;
  readonly terminalId: string;
}

export interface SidebarActions {
  readonly openAgent: (coreId: string, terminalId: string) => void;
  readonly markAgent: (coreId: string, terminalId: string, mark: InboxMark) => void;
  /** Goes to a Space, then runs `next` there. */
  readonly openSpace: (spaceId: string, next?: () => void) => void;
  readonly renameSpace: (spaceId: string, name: string) => void;
  readonly createSpace: (environmentId: string, machineId?: string) => void;
  readonly createTerminal: (spaceId: string) => void;
  readonly toggleScratch: () => void;
  readonly pickWorktree: (mode: "new" | "open") => void;
  readonly renameAgent: (terminalId: string, name: string) => void;
  /** Rejects with what to do when some of them still run. */
  readonly endAgents: (agents: readonly TerminalOfCore[]) => Promise<void>;
  /** Takes the Space off the window. What runs in it runs on, and a notice offers the way back. */
  readonly closeSpace: (spaceId: string) => void;
  readonly worktreeState: (spaceId: string) => Promise<WorktreeStateVm>;
  readonly removeWorktree: (spaceId: string, discardChanges: boolean) => Promise<void>;
  /** Resolves when it is over, also when the machine could not be reached. */
  readonly reconnectMachine: (
    environmentId: string,
    machineId: string,
    name: string,
  ) => Promise<void>;
  readonly removeMachine: (environmentId: string, machineId: string) => Promise<void>;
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

/** Ends programs. One that is gone already counts as ended. */
export async function endTerminals(terminals: readonly TerminalOfCore[]): Promise<void> {
  const results = await Promise.allSettled(
    terminals.map(({ coreId, terminalId }) => SigoInbox.endEntry(coreId, terminalId)),
  );
  const left = results.filter((result) => result.status === "rejected").length;
  if (left === 0) return;
  const what =
    terminals.length === 1 ? "Could not end it" : `${left} of ${terminals.length} still run`;
  throw new Error(`${what}. Check the computer and try again.`);
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** What each row of the sidebar does, through the native controllers. */
export const nativeSidebarActions: SidebarActions = {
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
  pickWorktree: (mode) =>
    void layout({ type: "openWorktreePicker", mode }).catch(
      failed("Could not list worktrees. Try again."),
    ),
  renameAgent: (terminalId, name) =>
    void layout({ type: "renameTerminal", terminalId, name }).catch(
      failed("Could not rename this agent. Try again."),
    ),
  endAgents: endTerminals,
  closeSpace: (spaceId) =>
    void layout({ type: "closeSpace", spaceId }).catch(
      failed("Could not close this Space. Check the Computer and try again."),
    ),
  worktreeState: (spaceId) => SigoLayout.worktreeState(spaceId),
  removeWorktree: (spaceId, discardChanges) => SigoLayout.removeWorktree(spaceId, discardChanges),
  reconnectMachine: (environmentId, machineId, name) =>
    SigoComputers.reconnectMachine(environmentId, machineId).catch((error: unknown) => {
      toast({
        tone: "danger",
        title: `Could not reach ${name}`,
        description: messageOf(error, "Check that it is on and in reach."),
      });
    }),
  removeMachine: (environmentId, machineId) =>
    SigoComputers.removeMachine(environmentId, machineId),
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
  // A Bot hidden from the sidebar is not in the slice, but it can still ask.
  const bot = all.find((candidate) => candidate.botId === id);
  actions.openPage(entry.coreId, bot?.route ?? `/?bots=${id}`, bot?.name ?? "Bot");
}
