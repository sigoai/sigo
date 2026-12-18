import { rightPanelCommandTitle, sidebarCommandTitle } from "@sigo/commands";
import { useStore } from "@sigo/state/react";
import { Link, useSearch } from "@tanstack/react-router";
import { Layers, PanelLeft, Plus, Search, Settings } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { AccountIcon } from "../account/account-chrome.tsx";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useDegradedModules } from "../desktop/daemon-state.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { AddPhoneFooterButton } from "../devices/desktop-add-phone.tsx";
import { formatPendingDeviceNotices } from "../devices/desktop-devices.tsx";
import { COMPUTER_NOTICE } from "../settings/settings-links.ts";
import { useSettingsLink } from "../settings/use-settings-link.ts";
import { workspacesLink } from "../workspaces/workspaces-links.ts";
import { rememberSidebarCollapsed } from "./chrome-preferences.ts";
import { TabBarReveal, useSidebarPhase } from "./desk-shell.tsx";
import type { RightRailProfile } from "./shell-motion.ts";
import { runShortcut, useShortcutHint, useShortcutTargets } from "./shortcuts.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";

// Sidebar chrome (DeskShell board, decisions 0055 / 0058 / 0069 / 0080 / 0084 / 0149): 44px header with a pinned sidebar toggle and new-terminal button,
// full-width Search field shaped like a row, and borderless footer (52px Labs + utilities when signed in; 60px Add phone + Account + Settings when signed out).
// Search and Add phone put their icon in the rows' 18px mark slot so their text starts on the sidebar's one left edge.

const HEADER_ICON_BUTTON =
  "grid size-7.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors duration-fast ease-standard hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

/** Visibility is window-scoped, initialized from the remembered device preference. */
export function useSidebarCollapsed() {
  const { chromeStore } = useWorkbenchStores();
  const collapsed = useStore(chromeStore, ({ sidebarCollapsed }) => sidebarCollapsed);
  function toggle() {
    const next = !chromeStore.getState().sidebarCollapsed;
    chromeStore.setState({ sidebarCollapsed: next });
    rememberSidebarCollapsed(next);
  }
  return { collapsed, toggle };
}

/** New terminal (`+`) button at the far right of the sidebar top row (DeskShell board); delegates to the active `new-terminal` shortcut handler. */
export function SidebarNewTerminalButton() {
  const stores = useWorkbenchStores();
  const desktop = useWorkbench().host;
  const hint = useShortcutHint("new-terminal", desktop);
  const targets = useShortcutTargets();
  const target = targets.get("new-terminal");
  const available = Boolean(target?.available);
  return (
    <button
      type="button"
      aria-label="New terminal"
      title={hint ? `New terminal ${hint}` : "New terminal"}
      disabled={!available}
      onClick={() => runShortcut("new-terminal", stores)}
      className={HEADER_ICON_BUTTON}
    >
      <Plus width={16} height={16} aria-hidden="true" />
    </button>
  );
}

/** Search trigger below the sidebar top row, shaped like the selected row below it: runs the `command-palette` Command (DeskShell board). */
export function SidebarSearchButton() {
  const stores = useWorkbenchStores();
  const hint = useShortcutHint("command-palette");
  return (
    <div role="toolbar" aria-label="Workbench commands" className="flex-none px-2.5 pb-2.5">
      <button
        type="button"
        aria-label="Jump to terminal or Space"
        title="Open command palette"
        data-palette-trigger=""
        aria-haspopup="dialog"
        onClick={() => runShortcut("command-palette", stores)}
        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-fill-regular px-2 text-left text-body text-fg-subtle hover:bg-fill-hover hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <span className="grid w-4.5 flex-none place-items-center">
          <Search aria-hidden="true" className="size-3.75" />
        </span>
        <span className="min-w-0 flex-1 truncate">Search</span>
        {hint && <span className="flex-none text-caption">{hint}</span>}
      </button>
    </div>
  );
}

/** Runs the `command-palette` Command when the sidebar is hidden. */
export function ToolbarPaletteButton() {
  const stores = useWorkbenchStores();
  return (
    <button
      type="button"
      data-palette-trigger=""
      aria-label="Open command palette"
      aria-haspopup="dialog"
      onClick={() => runShortcut("command-palette", stores)}
      className={HEADER_ICON_BUTTON}
    >
      <Search aria-hidden="true" className="size-3.75" />
    </button>
  );
}

/** Shared right-rail icon used by the persistent top-right anchor and standalone rail headers. */
export function PanelRightIcon() {
  return (
    <svg
      width={17}
      height={17}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      aria-hidden="true"
    >
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M10 3v10" />
    </svg>
  );
}

/**
 * Persistent top-right contextual Right rail toggle anchor pinned at the shell root (mirrors left sidebar toggle).
 * Invokes `toggle-right-panel`, updates contextual copy/shortcut hint for `files` and `bot-home`, and hides on `none` surfaces.
 */
export function RightRailToggleButton({
  profile,
  open,
}: {
  readonly profile: RightRailProfile;
  readonly open: boolean;
}) {
  const stores = useWorkbenchStores();
  const hint = useShortcutHint("toggle-right-panel");
  if (profile === "none") return null;
  const label = rightPanelCommandTitle(profile, open);
  const surfaceName = profile === "bot-home" ? "Bot home" : "Files";
  return (
    <button
      type="button"
      data-right-rail-toggle=""
      data-active={open || undefined}
      aria-label={label}
      aria-pressed={open}
      aria-controls={profile === "bot-home" ? "bot-home" : undefined}
      title={hint ? `${surfaceName} ${hint}` : surfaceName}
      onClick={() => runShortcut("toggle-right-panel", stores)}
      className="right-rail-icon-btn"
    >
      <PanelRightIcon />
    </button>
  );
}

/**
 * Persistent top-left sidebar toggle anchor (pinned beside macOS traffic lights on Desktop, or left edge on Web).
 * Mirrors the persistent top-right rail toggle so toggling never shifts button coordinates or drops keyboard focus.
 */
export function SidebarAnchorControls({
  collapsed,
  showPalette,
}: {
  readonly collapsed: boolean;
  readonly showPalette: boolean;
}) {
  const stores = useWorkbenchStores();
  const phase = useSidebarPhase();
  const hint = useShortcutHint("toggle-sidebar");
  const label = sidebarCommandTitle(collapsed);
  const tooltip = collapsed ? "Show sidebar" : "Hide sidebar";
  const showWebPalette = showPalette && phase !== "expanded";
  return (
    <>
      <button
        type="button"
        data-sidebar-toggle=""
        data-sidebar-collapse={collapsed ? undefined : ""}
        data-sidebar-expand={collapsed ? "" : undefined}
        data-active={!collapsed || undefined}
        aria-label={label}
        aria-pressed={!collapsed}
        title={hint ? `${tooltip} ${hint}` : tooltip}
        onClick={() => runShortcut("toggle-sidebar", stores)}
        className={HEADER_ICON_BUTTON}
      >
        <PanelLeft width={17} height={17} aria-hidden="true" />
      </button>
      {showWebPalette && (
        <TabBarReveal exiting={phase === "expanding"} slot="sidebar-palette-slot">
          <ToolbarPaletteButton />
        </TabBarReveal>
      )}
    </>
  );
}

/** Whether this workbench shell has a signed-in account (Desktop IPC account or browser account session). */
function useFooterSignedIn(): boolean {
  const workbench = useWorkbench();
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(workbench.host ? undefined : workbench.service);
  if (workbench.host) return desktopAccount.data?.kind === "signed_in";
  return Boolean(browserSession.data?.user);
}

/** Labs entry to the shared Workspaces view (decision 0069): a layers glyph that stays highlighted while the view is open. */
function WorkspacesFooterButton() {
  const open = useSearch({ strict: false, select: (search) => Boolean(search.workspaces) });
  return (
    <Link
      {...workspacesLink()}
      aria-label="Workspaces"
      aria-current={open ? "page" : undefined}
      title="Workspaces"
      data-slot="workspaces-footer-button"
      className={cn(HEADER_ICON_BUTTON, "no-underline", open && "bg-fill-selected text-fg!")}
    >
      <Layers aria-hidden="true" className="size-4" />
    </Link>
  );
}

/**
 * Sidebar footer (DeskShell board, decisions 0069 / 0080):
 * - Signed in (52px): Labs icon group on the left, utilities (Add phone + Settings) on the right; account lives in Settings.
 * - Signed out (60px): Add phone + Account and devices + Settings.
 */
export function WorkbenchFooter({
  noticeCount,
  addPhone,
}: {
  /** Count of pending device notices (unconfirmed new devices and pending approval requests). */
  noticeCount: number;
  /** Only desktop and local browser include "Add phone". */
  addPhone: boolean;
}) {
  const account = useSettingsLink("account");
  const settings = useSettingsLink();
  const signedIn = useFooterSignedIn();
  // The hint follows the effective `settings` binding (custom, disabled, or platform default), never a fixed chord.
  const settingsHint = useShortcutHint("settings");
  const settingsTitle = settingsHint ? `Settings ${settingsHint}` : "Settings";
  const pendingSuffix = noticeCount ? `, ${formatPendingDeviceNotices(noticeCount)}` : "";
  // Degraded modules never interrupt work: a dot on Settings leads to This computer, which explains them (decision 0152).
  const computerNotice = useDegradedModules().length > 0;
  const settingsLabel = `Settings${signedIn ? pendingSuffix : ""}${computerNotice ? `, ${COMPUTER_NOTICE}` : ""}`;
  const accountLabel = `Account and devices${pendingSuffix}`;
  return (
    <div
      aria-label="Footer"
      className={cn(
        "flex flex-none items-center",
        signedIn ? "h-13 gap-0.5 px-3" : "h-15 gap-1 pr-3 pl-2.5",
      )}
      data-slot="workbench-footer"
    >
      {signedIn ? (
        <>
          <div role="group" aria-label="Labs" className="flex items-center gap-0.5">
            <WorkspacesFooterButton />
          </div>
          <span className="flex-1" />
          {addPhone && <AddPhoneFooterButton iconOnly />}
        </>
      ) : (
        <>
          {addPhone ? (
            <Link
              {...account}
              data-workbench-settings=""
              aria-label="Add phone"
              title="Add phone"
              className="flex h-7.5 flex-1 items-center gap-2 rounded-row px-2 text-body text-fg-muted! no-underline hover:bg-fill-hover hover:text-fg! focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            >
              <span className="grid w-4.5 flex-none place-items-center">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  aria-hidden="true"
                >
                  <rect x="4.5" y="1.5" width="7" height="13" rx="1.6" />
                  <path d="M7 12.5h2" />
                </svg>
              </span>
              <span className="flex-1 text-left">Add phone</span>
            </Link>
          ) : (
            <span className="flex-1" />
          )}
          <Link
            {...account}
            data-workbench-settings=""
            aria-label={accountLabel}
            title="Account and devices"
            className={cn(HEADER_ICON_BUTTON, "relative text-fg-muted! no-underline")}
          >
            <AccountIcon />
            {noticeCount > 0 && (
              <span
                aria-hidden="true"
                data-slot="notice-dot"
                className="absolute top-1 right-1 size-2 rounded-capsule bg-status-attention"
              />
            )}
          </Link>
        </>
      )}
      <Link
        {...settings}
        data-workbench-settings=""
        aria-label={settingsLabel}
        title={settingsTitle}
        className={cn(HEADER_ICON_BUTTON, "relative text-fg-muted! no-underline")}
      >
        <Settings width={17} height={17} aria-hidden="true" />
        {((signedIn && noticeCount > 0) || computerNotice) && (
          <span
            aria-hidden="true"
            data-slot="notice-dot"
            className="absolute top-1 right-1 size-2 rounded-capsule bg-status-attention"
          />
        )}
      </Link>
    </div>
  );
}
