import type {
  AgentAvailabilityVm,
  LayoutShellSnapshot,
  TabBarSliceVm,
  TabItemSliceVm,
} from "sigo-native";

import { NEW_TERMINAL_DIALOG_COMMAND_TITLE } from "../../shortcuts/desktop-command-routing.ts";
import { getBrandAsset, type DesktopMenuEntry } from "../../ui/index.ts";
import { type ScratchMenuState, scratchDisabledHint } from "../scratch/scratch-sheet-model.ts";

/** Maximum capsule width for a single tab in points (`DeskShell.dc.html`, Decision 0084). */
export const TAB_MAX_WIDTH = 220;
/** Minimum compressed capsule width before horizontal scrolling kicks in (`DeskShell.dc.html`). */
export const TAB_MIN_WIDTH = 120;
/** Gap between adjacent tab capsules in points (`DeskShell.dc.html`). */
export const TAB_GAP = 2;
/** Fading edge mask length in points on the horizontal tab `<Scroll>`. */
export const TAB_FADING_EDGE_LENGTH = 24;

export type TabStatusBadgeTone = "attention" | "active";

export type TabStripMode = "fit" | "compress" | "scroll";

export interface TabStripLayout {
  readonly mode: TabStripMode;
  readonly tabWidth: number | null;
  readonly tabMaxWidth: number;
  readonly tabMinWidth: number;
  readonly overflowing: boolean;
}

export type AgentPresetId = "claude" | "codex" | "openCode" | "antigravity";

export interface AgentPresetDescriptor {
  readonly id: AgentPresetId;
  readonly availabilityKey: keyof AgentAvailabilityVm;
  readonly brand: "claude" | "codex" | "opencode" | "antigravity";
  readonly label: string;
}

export const TAB_AGENT_PRESETS: readonly AgentPresetDescriptor[] = [
  { id: "claude", availabilityKey: "claude", brand: "claude", label: "Claude Code" },
  { id: "codex", availabilityKey: "codex", brand: "codex", label: "Codex" },
  { id: "openCode", availabilityKey: "opencode", brand: "opencode", label: "OpenCode" },
  {
    id: "antigravity",
    availabilityKey: "antigravity",
    brand: "antigravity",
    label: "Antigravity",
  },
];

export const DEFAULT_AGENT_AVAILABILITY: AgentAvailabilityVm = {
  claude: "unspecified",
  codex: "unspecified",
  opencode: "unspecified",
  antigravity: "unspecified",
};

/**
 * Computes how tabs size inside the available strip width (`DeskShell.dc.html`):
 * - Fit: each tab sizes to content up to `220px`.
 * - Compress: when full, tabs shrink evenly down to `120px`.
 * - Scroll: beyond `120px` per tab, each tab holds `120px` and the strip scrolls horizontally
 *   with a `24px` fading edge.
 */
export function computeTabStripLayout(tabCount: number, availableWidth: number): TabStripLayout {
  if (tabCount <= 0 || availableWidth <= 0) {
    return {
      mode: "fit",
      tabWidth: null,
      tabMaxWidth: TAB_MAX_WIDTH,
      tabMinWidth: 0,
      overflowing: false,
    };
  }

  const totalGap = Math.max(0, tabCount - 1) * TAB_GAP;
  const maxTotal = tabCount * TAB_MAX_WIDTH + totalGap;
  if (maxTotal <= availableWidth) {
    return {
      mode: "fit",
      tabWidth: null,
      tabMaxWidth: TAB_MAX_WIDTH,
      tabMinWidth: 0,
      overflowing: false,
    };
  }

  const minTotal = tabCount * TAB_MIN_WIDTH + totalGap;
  if (minTotal <= availableWidth) {
    const evenWidth = Math.floor((availableWidth - totalGap) / tabCount);
    const clamped = Math.max(TAB_MIN_WIDTH, Math.min(TAB_MAX_WIDTH, evenWidth));
    return {
      mode: "compress",
      tabWidth: clamped,
      tabMaxWidth: clamped,
      tabMinWidth: TAB_MIN_WIDTH,
      overflowing: false,
    };
  }

  return {
    mode: "scroll",
    tabWidth: TAB_MIN_WIDTH,
    tabMaxWidth: TAB_MIN_WIDTH,
    tabMinWidth: TAB_MIN_WIDTH,
    overflowing: true,
  };
}

/**
 * Resolves the 7px knockout status badge overlaid on the bottom-right corner of a tab's 16px icon.
 * Only `Needs you` (including `Error`) and `In progress` display a badge; `Done` and `Idle` do not.
 */
export function resolveTabStatusBadge(agentState: string | null): TabStatusBadgeTone | null {
  if (!agentState) return null;
  const normalized = agentState.trim().toLowerCase();
  if (normalized === "needs you" || normalized === "error" || normalized === "attention") {
    return "attention";
  }
  if (normalized === "in progress" || normalized === "active") {
    return "active";
  }
  return null;
}

/**
 * Resolves the uppercase initial displayed inside the 20x20 collapsed Space letter tile.
 */
export function resolveSpaceInitial(spaceName: string): string {
  const trimmed = spaceName.trim();
  if (trimmed.length === 0) return "S";
  return (trimmed[0] ?? "S").toUpperCase();
}

export interface TabDragPayload {
  readonly kind: "sigo-tab";
  readonly spaceId: string;
  readonly tabId: string;
}

export function isTabDragPayload(value: unknown): value is TabDragPayload {
  if (typeof value !== "object" || value === null) return false;
  if (!("kind" in value) || !("spaceId" in value) || !("tabId" in value)) return false;
  return (
    value.kind === "sigo-tab" &&
    typeof value.spaceId === "string" &&
    typeof value.tabId === "string"
  );
}

/**
 * Computes the destination index for reordering a dragged tab within the same Space.
 * Returns `null` when dropping onto the same effective slot.
 */
export function computeTabDropIndex(
  tabs: readonly Pick<TabItemSliceVm, "id">[],
  draggedTabId: string,
  targetTabId: string,
  dropX: number,
  targetWidth: number,
): number | null {
  const fromIndex = tabs.findIndex((tab) => tab.id === draggedTabId);
  const targetIndex = tabs.findIndex((tab) => tab.id === targetTabId);
  if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return null;

  const insertAfter = targetWidth > 0 && dropX >= targetWidth / 2;
  let desiredIndex = insertAfter ? targetIndex + 1 : targetIndex;
  if (fromIndex < desiredIndex) {
    desiredIndex -= 1;
  }
  const clamped = Math.max(0, Math.min(tabs.length - 1, desiredIndex));
  return clamped === fromIndex ? null : clamped;
}

/**
 * Detects remote layout version / CAS conflict errors during inline Space or Tab rename.
 */
export function isRemoteVersionConflict(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  const lower = message.toLowerCase();
  return (
    lower.includes("conflict") ||
    lower.includes("version") ||
    lower.includes("stale") ||
    lower.includes("mismatch") ||
    lower.includes("aborted")
  );
}

export interface CreateMenuActions {
  readonly availability: AgentAvailabilityVm;
  readonly scratch?: ScratchMenuState;
  readonly onCreateTerminal: () => void;
  readonly onOpenNewTerminal?: () => void;
  readonly onToggleScratch: () => void;
  readonly onCreateAgent: (preset: AgentPresetId) => void;
  readonly onCreateSpace: () => void;
  readonly onNewWorktree: () => void;
  readonly onOpenWorktree: () => void;
}

/**
 * Builds the native macOS `NSMenu` model for the TabBar `+` Create trigger
 * (`DeskShell.dc.html`, Decision 0156, `DP-063`).
 */
export function buildCreateMenuEntries(actions: CreateMenuActions): readonly DesktopMenuEntry[] {
  const agentItems: DesktopMenuEntry[] = [];
  for (const preset of TAB_AGENT_PRESETS) {
    const rawState = actions.availability[preset.availabilityKey];
    const missing = rawState === "missing";
    if (missing) {
      agentItems.push({
        id: `create-agent-${preset.id}`,
        label: `${preset.label} - Not installed`,
        icon: getBrandAsset(preset.brand),
        disabled: true,
      });
    } else {
      agentItems.push({
        id: `create-agent-${preset.id}`,
        label: preset.label,
        icon: getBrandAsset(preset.brand),
        disabled: false,
        onSelect: () => {
          actions.onCreateAgent(preset.id);
        },
      });
    }
  }

  return [
    {
      id: "create-terminal",
      label: "Terminal",
      icon: "terminal",
      shortcut: "mod+t",
      onSelect: actions.onCreateTerminal,
    },
    {
      id: "open-new-terminal-dialog",
      label: NEW_TERMINAL_DIALOG_COMMAND_TITLE,
      icon: "terminal",
      ...(actions.onOpenNewTerminal ? { onSelect: actions.onOpenNewTerminal } : { disabled: true }),
    },
    (() => {
      const scratch = actions.scratch ?? {
        open: false,
        canOpen: true,
        disabledReason: "",
        foregroundBusy: false,
      };
      const disabled = !scratch.open && (!scratch.canOpen || scratch.disabledReason.length > 0);
      const statusDot = !scratch.open && !disabled && scratch.foregroundBusy && scratch.canOpen;
      const hint = disabled ? scratchDisabledHint(scratch.disabledReason) : undefined;
      return {
        id: "create-scratch",
        label: scratch.open ? "Hide Scratch" : "New Scratch Terminal",
        icon: statusDot ? ("terminal-active" as const) : ("terminal" as const),
        ...(disabled ? { disabled: true } : { shortcut: "mod+j" }),
        ...(hint !== undefined ? { hint } : {}),
        ...(statusDot ? { statusDot: true } : {}),
        onSelect: actions.onToggleScratch,
      };
    })(),
    { type: "separator" },
    ...agentItems,
    { type: "separator" },
    {
      id: "create-space",
      label: "New space",
      icon: "folder",
      onSelect: actions.onCreateSpace,
    },
    {
      id: "create-new-worktree",
      label: "New worktree...",
      icon: "git-branch",
      onSelect: actions.onNewWorktree,
    },
    {
      id: "create-open-worktree",
      label: "Open worktree...",
      icon: "folder-open",
      onSelect: actions.onOpenWorktree,
    },
  ];
}

export interface TabContextMenuActions {
  readonly tabIndex: number;
  readonly tabCount: number;
  readonly onRename: () => void;
  readonly onMoveToIndex: (index: number) => void;
  readonly onClose: () => void;
}

/**
 * Builds the native macOS `NSMenu` model for right-clicking a Tab capsule (`SIGO-1107`).
 */
export function buildTabContextMenuEntries(
  actions: TabContextMenuActions,
): readonly DesktopMenuEntry[] {
  const canMoveLeft = actions.tabIndex > 0;
  const canMoveRight = actions.tabIndex >= 0 && actions.tabIndex < actions.tabCount - 1;

  return [
    {
      id: "tab-rename",
      label: "Rename tab",
      icon: "pencil",
      onSelect: actions.onRename,
    },
    {
      id: "tab-move",
      label: "Move tab",
      icon: "arrow-right",
      disabled: actions.tabCount <= 1,
      submenu: [
        {
          id: "tab-move-left",
          label: "Move left",
          disabled: !canMoveLeft,
          ...(canMoveLeft
            ? {
                onSelect: () => {
                  actions.onMoveToIndex(actions.tabIndex - 1);
                },
              }
            : {}),
        },
        {
          id: "tab-move-right",
          label: "Move right",
          disabled: !canMoveRight,
          ...(canMoveRight
            ? {
                onSelect: () => {
                  actions.onMoveToIndex(actions.tabIndex + 1);
                },
              }
            : {}),
        },
        { type: "separator" },
        {
          id: "tab-move-start",
          label: "Move to start",
          disabled: !canMoveLeft,
          ...(canMoveLeft
            ? {
                onSelect: () => {
                  actions.onMoveToIndex(0);
                },
              }
            : {}),
        },
        {
          id: "tab-move-end",
          label: "Move to end",
          disabled: !canMoveRight,
          ...(canMoveRight
            ? {
                onSelect: () => {
                  actions.onMoveToIndex(actions.tabCount - 1);
                },
              }
            : {}),
        },
      ],
    },
    { type: "separator" },
    {
      id: "tab-close",
      label: "Close tab",
      icon: "x",
      destructive: true,
      onSelect: actions.onClose,
    },
  ];
}

export interface SpaceContextMenuActions {
  readonly onRenameSpace: () => void;
}

/**
 * Builds the native macOS `NSMenu` model for right-clicking the collapsed Space tile (`SIGO-1107`).
 */
export function buildSpaceContextMenuEntries(
  actions: SpaceContextMenuActions,
): readonly DesktopMenuEntry[] {
  return [
    {
      id: "space-rename",
      label: "Rename space",
      icon: "pencil",
      onSelect: actions.onRenameSpace,
    },
  ];
}

/**
 * Formats the conditional directory freshness hint displayed in the titlebar trailing slot.
 * Returns `null` when directory state is fresh or unknown.
 */
export function formatDirectorySyncHint(freshness: string): string | null {
  const normalized = freshness.trim().toLowerCase();
  if (normalized === "syncing" || normalized === "loading" || normalized === "refreshing") {
    return "Syncing";
  }
  if (normalized === "stale" || normalized === "outdated") {
    return "Directory stale";
  }
  return null;
}

/**
 * Adapts a legacy `LayoutShellSnapshot` into `TabBarSliceVm` when `SigoProjection.tabBar()`
 * is not explicitly supplied by a caller.
 */
export function adaptLayoutToTabBarSlice(layout: LayoutShellSnapshot): TabBarSliceVm {
  const activeSpace = layout.spaces.find((space) => space.active);
  return {
    environmentId: "local",
    spaceId: layout.activeSpaceId,
    spaceName: activeSpace?.name || "Space",
    activeTabId: layout.activeTabId,
    viewerPresence: "",
    directoryFreshness: "fresh",
    tabs: layout.tabs.map((tab) => ({
      id: tab.id,
      title: tab.name,
      explicitName: null,
      paneCount: tab.paneCount,
      active: tab.active,
      zoomed: false,
      available: tab.available,
      programKey: null,
      programName: null,
      isAgent: false,
      agentState: null,
    })),
  };
}
