import { itemScope } from "@sigo/commands";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useState, type MouseEvent } from "react";

import { SplitSidebar } from "../../ui/index.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountBots, useBotsSidebarHidden } from "../bots/bots-api.ts";
import { buildBotsSidebarSection } from "../bots/bots-sidebar.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { ExplainerEntry } from "../explainers/explainer-entry.tsx";
import { useInboxes } from "../inbox/inbox-api.ts";
import { InboxBadge, InboxPanel } from "../inbox/inbox-sidebar.tsx";
import { QueueModeDialog } from "../inbox/queue-mode-dialog.tsx";
import { useAccountWorkspaceInbox } from "../inbox/workspace-inbox-items.tsx";
import { useSettingsLink } from "../settings/use-settings-link.ts";
import { TERMINAL_ROUTE, terminalFromParams } from "../terminals/terminal-links.ts";
import { CommandPalette } from "./command-palette.tsx";
import { ComputerFilter } from "./computer-filter.tsx";
import {
  mergeInboxes,
  useComputerFilter,
  useComputers,
  visibleComputers,
  type ComputerStatus,
} from "./computers.ts";
import { useLayoutLiveBatch, useLayoutPushAvailable } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { PaletteMemorySync } from "./palette-memory-sync.tsx";
import { WindowCloseCommands } from "./reopen-closed-command.tsx";
import { runShortcut, useShortcut, useShortcutHint } from "./shortcuts.ts";
import { ComputerSpaces } from "./sidebar-spaces.tsx";
import { useTerminalSpaceNames } from "./terminal-spaces.ts";
import {
  SidebarNewTerminalButton,
  SidebarSearchButton,
  WorkbenchFooter,
} from "./workbench-chrome.tsx";
import { useComputerClient, useWorkbench } from "./workbench-context.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";

function LayoutLiveIndicator({
  environmentId,
  coreId,
  enabled,
}: {
  environmentId: string;
  coreId: string;
  enabled: boolean;
}) {
  const client = useComputerClient(environmentId);
  const live = useLayoutPushAvailable(client, coreId);
  return (
    <span
      hidden
      data-slot="layout-live"
      data-core={coreId}
      data-live={enabled && live ? "true" : "false"}
    />
  );
}

/** Mounted on the persistent sidebar layer so collapsing Spaces does not unmount it (SIGO-196): eligible local and Machine target cores on one Computer share a single `/api/layout/watch` stream. */
function ComputerLayoutLive({
  environmentId,
  cores,
  status,
}: {
  environmentId: string;
  cores: TerminalDirectory["cores"];
  status: ComputerStatus;
}) {
  const client = useComputerClient(environmentId);
  const watchableCoreIds = cores
    .filter((core) => layoutReadable(status, core.machine))
    .map((core) => core.coreId);
  useLayoutLiveBatch(
    client,
    watchableCoreIds,
    watchableCoreIds.length > 0,
    cores.map(({ coreId }) => coreId),
  );
  return (
    <>
      {cores.map((core) => (
        <LayoutLiveIndicator
          key={core.coreId}
          environmentId={environmentId}
          coreId={core.coreId}
          enabled={layoutReadable(status, core.machine)}
        />
      ))}
    </>
  );
}

// DeskShell board sidebar (decisions 0055 / 0058 / 0084 / 0149): 44px header with collapse + new-terminal buttons,
// Search field, upper Spaces (max 45%), lower Inbox (fills remaining height), and borderless footer. Rows are 13px at 30px
// (nested 26px), headers 24px, labels and metadata 11px, and every row's text starts on one left edge (44px).
// Both sections collapse and scroll independently; collapsed state is saved by the shell.
// Spaces group by computer (ComputerSpaces), not by core. The signed-in sidebar can aggregate every computer on the account (SIGO-112).
// The computer filter scopes Spaces, terminal Inbox, and Bots, and sets the default desktop search scope.

export function WorkbenchSidebar({
  directory,
  directoryError,
  sidebarCollapsed,
  selectedSpace,
  selectedBotId,
  chrome,
}: {
  /** Directory of the main-area computer; desktop keeps the sidebar even when local core is unreachable so footer entries remain usable. */
  directory: TerminalDirectory | undefined;
  directoryError: boolean;
  sidebarCollapsed: boolean;
  /** Space displayed in the workbench main area; undefined on a Bot page or an empty workbench. */
  selectedSpace: { environmentId: string; coreId: string; spaceId: string } | undefined;
  /** Currently open Bot conversation ID, if viewing a Bot page. */
  selectedBotId?: string | undefined;
  /** Footer entries and badge count provided by the platform shell. */
  chrome: {
    noticeCount: number;
    addPhone: boolean;
  };
}) {
  const workbench = useWorkbench();
  const desktop = workbench.host;
  const navigate = useNavigate();
  const router = useRouter();
  function openDesktopTerminalLink(event: MouseEvent) {
    if (event.button !== 1 || event.defaultPrevented || !(event.target instanceof Element)) return;
    const anchor = event.target.closest("a");
    if (!(anchor instanceof HTMLAnchorElement) || anchor.protocol !== "sigo-local:") return;
    const [, params, match] = router.getMatchedRoutes(anchor.pathname);
    const reference = match?.id === TERMINAL_ROUTE && terminalFromParams(params);
    if (!reference) return;
    event.preventDefault();
    anchor.click();
  }
  const accountSettings = useSettingsLink("account");
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(desktop ? undefined : workbench.service);
  // Decision 0080: Bots belong to an account. On Desktop (and browsers with an account service) when signed out,
  // keep the Bots section visible with no Bots and route creation entries to Settings -> Account.
  // Local-only browser mode (!desktop && !workbench.service) keeps direct local Bot creation enabled.
  const botsSignedOut = desktop
    ? desktopAccount.data?.kind !== "signed_in"
    : workbench.service !== undefined && browserSession.data === null;
  const nextHint = useShortcutHint("next-attention", desktop);
  const { computers, signedIn, settled } = useComputers(directory, directoryError);
  const { filter, setFilter } = useComputerFilter(
    desktop ? workbench.localEnvironmentId : undefined,
  );
  const activeFilter =
    signedIn && computers.some(({ environmentId }) => environmentId === filter) ? filter : "all";
  const visible = visibleComputers(computers, activeFilter);
  const visibleEnvIds = visible.map(({ environmentId }) => environmentId);
  const inboxes = useInboxes(visibleEnvIds);
  const {
    bots: fetchedBots,
    presenceByEnv,
    entries: fetchedBotInboxTasks,
  } = useAccountBots(
    botsSignedOut ? [] : visibleEnvIds,
    visible.map((computer) => ({
      environmentId: computer.environmentId,
      name: computer.name,
      offline: computer.status === "offline",
      isCloud: computer.isCloud,
      cloudState: computer.cloudState,
      quotaExhausted: computer.quotaExhausted,
    })),
  );
  const bots = botsSignedOut ? [] : fetchedBots;
  const botInboxTasks = botsSignedOut ? [] : fetchedBotInboxTasks;
  const openNewBot = () => {
    if (botsSignedOut) {
      void navigate(accountSettings);
      return;
    }
    setNewBotOpen(true);
  };
  const inbox = mergeInboxes(visible, inboxes);
  const workspaceInbox = useAccountWorkspaceInbox(true);
  const hasQueueItems =
    botInboxTasks.some((entry) => entry.inboxGroup === "attention" && entry.pendingCard) ||
    (inbox.inbox?.entries ?? []).some((entry) => entry.group === "attention" && !entry.mark.muted);
  // Inbox row subtitles use a terminal -> Space mapping sharing the same layout queries as Spaces.
  const spaceNames = useTerminalSpaceNames(visible);
  const [botsOpen, setBotsOpen] = useState(true);
  const [inboxOpen, setInboxOpen] = useState(true);
  // Collapsed computer rows in Spaces (decision 0157), kept here like the section toggles so they outlive a collapsed Spaces section.
  const [closedComputers, setClosedComputers] = useState<ReadonlySet<string>>(() => new Set());
  function toggleComputer(environmentId: string) {
    setClosedComputers((closed) => {
      const next = new Set(closed);
      if (!next.delete(environmentId)) next.add(environmentId);
      return next;
    });
  }
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const { hidden: botsHidden, hide: hideBots, show: showBots } = useBotsSidebarHidden();
  const onlineLocalComputer = visible.find((c) => !c.isCloud && c.status === "online");
  const newBotTarget = onlineLocalComputer ??
    visible.find(({ local }) => local) ??
    visible[0] ?? { environmentId: workbench.environmentId, name: "This computer" };
  const { paletteOpen, paletteGeneration, paletteScope, openPalette, closePalette } =
    useWorkbenchOverlays();
  const settingsOpen = useSearch({ strict: false, select: (search) => !!search.settings });
  // Root search (ADR-0065, SIGO-738): Cmd+K / Ctrl+Shift+K everywhere, Workspaces included; there is no separate
  // Workspace listener, so one key press reaches exactly one entry.
  useShortcut("command-palette", () => {
    if (paletteOpen) closePalette();
    else return openPalette();
  });
  // Commands Scope (ADR-0065): opens the palette with the Commands chip, or closes it like the root shortcut.
  useShortcut("search-commands", () => {
    if (paletteOpen) closePalette();
    else return openPalette(itemScope("command"));
  });
  return (
    <aside
      className="workbench-sidebar"
      aria-label="Sidebar"
      onAuxClick={desktop ? openDesktopTerminalLink : undefined}
      aria-hidden={sidebarCollapsed || undefined}
    >
      <div className="workbench-sidebar-inner">
        <div className="workbench-titlebar">
          <SidebarNewTerminalButton />
        </div>
        <SidebarSearchButton />
        <WindowCloseCommands computers={computers} settled={settled} />
        <PaletteMemorySync computers={computers} settled={settled} selectedBotId={selectedBotId} />
        {visible.map(({ environmentId, directory: shown, status }) => (
          <ComputerLayoutLive
            key={environmentId}
            environmentId={environmentId}
            cores={shown?.cores ?? []}
            status={status}
          />
        ))}
        <SplitSidebar
          aria-label={
            botsSignedOut || (!botsHidden && bots.length > 0)
              ? "Bots, Spaces and Inbox"
              : "Inbox and Spaces"
          }
          leading={
            botsHidden && !botsSignedOut
              ? undefined
              : buildBotsSidebarSection({
                  bots,
                  presenceByEnv,
                  selectedBotId,
                  signedOut: botsSignedOut,
                  open: botsOpen,
                  onOpenChange: setBotsOpen,
                  onNewBot: openNewBot,
                  onHide: hideBots,
                })
          }
          top={{
            slot: "sidebar-spaces",
            title: "Spaces",
            // Hide computer filter when signed out because only the local computer exists.
            action: signedIn && (
              <ComputerFilter
                computers={computers}
                filter={activeFilter}
                labelLocal={desktop}
                onChange={setFilter}
              />
            ),
            content: visible.some(({ directory: shown, local }) => shown || !local) ? (
              visible.map((computer, index) => (
                <ComputerSpaces
                  key={computer.environmentId}
                  computer={computer}
                  inboxEntries={inboxes[index]?.inbox?.entries ?? []}
                  open={!closedComputers.has(computer.environmentId)}
                  filter={
                    signedIn
                      ? {
                          only: activeFilter === computer.environmentId,
                          onChange: setFilter,
                        }
                      : undefined
                  }
                  onToggle={() => toggleComputer(computer.environmentId)}
                  selected={
                    computer.environmentId === selectedSpace?.environmentId
                      ? selectedSpace
                      : undefined
                  }
                />
              ))
            ) : (
              <p className="m-0 px-2 text-body-sm text-fg-subtle">
                No available core on this computer.
              </p>
            ),
          }}
          bottom={{
            slot: "sidebar-inbox",
            title: "Inbox",
            adornment: !inboxOpen && (
              <InboxBadge
                state={inbox}
                botTasks={botInboxTasks}
                workspaceItems={workspaceInbox.items}
              />
            ),
            action: (
              <div className="flex items-center gap-1">
                {hasQueueItems && (
                  <button
                    type="button"
                    data-slot="inbox-queue-button"
                    title="Handle one by one"
                    onClick={() => setQueueOpen(true)}
                    className="inline-flex h-4.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                  >
                    Handle one by one
                  </button>
                )}
                <button
                  type="button"
                  data-slot="inbox-next-button"
                  title={nextHint ? `Next needs you (${nextHint})` : "Next needs you"}
                  onClick={() => {
                    runShortcut("next-attention");
                  }}
                  className="mr-1.5 inline-flex h-4.5 flex-none cursor-pointer items-center gap-1 rounded-capsule border-0 bg-transparent px-2 text-caption font-medium text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  Next
                  {nextHint && <span className="font-normal text-fg-subtle">{nextHint}</span>}
                </button>
              </div>
            ),
            open: inboxOpen,
            onOpenChange: setInboxOpen,
            // The Cmd+J handler lives in Inbox and must stay mounted while collapsed.
            keepMounted: true,
            content: (
              <InboxPanel
                state={inbox}
                botTasks={botInboxTasks}
                workspaceInbox={workspaceInbox}
                sidebarCollapsed={sidebarCollapsed}
                spaceNames={spaceNames}
                onReveal={() => setInboxOpen(true)}
              />
            ),
          }}
        />
        {!sidebarCollapsed && <ExplainerEntry sidebar />}
        <WorkbenchFooter {...chrome} />
        <CommandPalette
          open={paletteOpen && !settingsOpen}
          generation={paletteGeneration}
          initialScope={paletteScope}
          onOpenChange={closePalette}
          computers={computers}
          filter={activeFilter}
          scopeByComputer={desktop && signedIn}
          botsHidden={botsHidden && !botsSignedOut}
          onNewBot={openNewBot}
          onShowBots={showBots}
          selectedSpace={
            selectedSpace && directory
              ? { environmentId: directory.environmentId, coreId: selectedSpace.coreId }
              : undefined
          }
        />
        <NewBotDialog
          open={newBotOpen}
          onOpenChange={setNewBotOpen}
          environmentId={newBotTarget.environmentId}
          computerName={newBotTarget.name}
          localOnline={Boolean(onlineLocalComputer)}
          onCreated={showBots}
        />
        <QueueModeDialog
          open={queueOpen}
          botTasks={botInboxTasks}
          terminalEntries={inbox.inbox?.entries ?? []}
          onClose={() => setQueueOpen(false)}
        />
      </div>
    </aside>
  );
}
