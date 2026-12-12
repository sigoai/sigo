import { itemScope } from "@sigo/commands";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useEffect, useState, type MouseEvent } from "react";

import { SplitSidebar } from "../../ui/index.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountBots, useBotsSidebarHidden } from "../bots/bots-api.ts";
import { buildBotsSidebarSection } from "../bots/bots-sidebar.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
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
import { useShortcut, useShortcutHint } from "./shortcuts.ts";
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

/** Mounted on the persistent sidebar layer so collapsing Spaces does not unmount it (SIGO-196): multiple local cores on one computer share a single `/api/layout/watch` stream. */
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
    .filter((core) => layoutReadable(status, core.machine) && !core.machine)
    .map((core) => core.coreId);
  useLayoutLiveBatch(client, watchableCoreIds, watchableCoreIds.length > 0);
  return (
    <>
      {cores.map((core) => (
        <LayoutLiveIndicator
          key={core.coreId}
          environmentId={environmentId}
          coreId={core.coreId}
          enabled={layoutReadable(status, core.machine) && !core.machine}
        />
      ))}
    </>
  );
}

// DeskShell board sidebar (decisions 0055 / 0058 / 0084): 44px header with collapse + new-terminal buttons,
// capsule Search bar, upper Spaces (max 45%), lower Inbox (fills remaining height), and 60px borderless footer.
// Both sections collapse and scroll independently; collapsed state is saved by the shell.
// Spaces group by computer (ComputerSpaces), not by core. When signed in, desktop aggregates all computers on the account (SIGO-112),
// and the "All computers" dropdown in the Spaces header filters Inbox, Spaces, and Cmd+K to a single computer.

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
  const { computers, signedIn } = useComputers(directory, directoryError);
  const { filter, setFilter } = useComputerFilter();
  const visible = visibleComputers(computers, signedIn ? filter : "all");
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
  const workspacesOpen = useSearch({
    strict: false,
    select: (search) => Boolean(search.workspaces),
  });
  useShortcut("command-palette", () => {
    if (paletteOpen) closePalette();
    else return openPalette();
  });
  // Commands Scope (ADR-0065): opens the palette with the Commands chip, or closes it like the root shortcut.
  useShortcut("search-commands", () => {
    if (paletteOpen) closePalette();
    else return openPalette(itemScope("command"));
  });
  // Decision 0124: while a Workspace is open, Cmd+K / Ctrl+K toggles the Command menu for Task search
  // without changing terminal Cmd+K behavior when outside Workspaces.
  useEffect(() => {
    if (!workspacesOpen || settingsOpen || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (paletteOpen) closePalette();
      else openPalette();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [workspacesOpen, settingsOpen, paletteOpen, openPalette, closePalette]);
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
        <SidebarSearchButton onOpen={() => openPalette()} />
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
              <ComputerFilter computers={computers} filter={filter} onChange={setFilter} />
            ),
            content: visible.some(({ directory: shown, local }) => shown || !local) ? (
              visible.map((computer, index) => (
                <ComputerSpaces
                  key={computer.environmentId}
                  computer={computer}
                  inboxEntries={inboxes[index]?.inbox?.entries ?? []}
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
                {nextHint && (
                  <kbd
                    title="Next needs you"
                    className="mr-1.5 inline-flex h-4.5 flex-none items-center rounded-capsule bg-fill-regular px-1.75 font-sans text-caption text-fg-subtle"
                  >
                    {nextHint}
                  </kbd>
                )}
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
        <WorkbenchFooter {...chrome} />
        <CommandPalette
          open={paletteOpen && !settingsOpen}
          generation={paletteGeneration}
          initialScope={paletteScope}
          onOpenChange={closePalette}
          computers={computers}
          filter={signedIn ? filter : "all"}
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
