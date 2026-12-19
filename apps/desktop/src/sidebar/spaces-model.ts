import type {
  ComputerEntrySnapshot,
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";

export interface ComputerFilterOption {
  readonly environmentId: string;
  readonly name: string;
  readonly isSelf: boolean;
}

export interface ComputerStatusInfo {
  /** Inline status label shown next to the Computer name, or `null` when silent (e.g. online self). */
  readonly label: string | null;
  /** Semantic tone for the status text. */
  readonly tone: "subtle" | "attention" | "danger" | "done";
  /** Whether to show an inline Retry action button. */
  readonly showRetry: boolean;
  /** Whether the Computer is visually offline/unreachable (softens Space tiles and rows). */
  readonly offlineVisual: boolean;
}

export interface SpaceRenderMeta {
  readonly space: SidebarSpaceSliceVm;
  /** True when a nested linked worktree row has another nested sibling immediately below it. */
  readonly hasNextSibling: boolean;
}

/**
 * Extracts a single uppercase neutral letter for a Space's 18x18 tile (Decision 0055 / 0149).
 */
export function spaceInitial(displayName: string): string {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) return "S";
  // Skip leading "~/" or "/" path prefixes when deriving an initial from a path-derived name.
  const stripped = trimmed.replace(/^[~/\\]+/, "");
  const source = stripped.length > 0 ? stripped : trimmed;
  const firstAlnum = /[A-Za-z0-9]/.exec(source)?.[0] ?? source[0] ?? "S";
  return firstAlnum.toUpperCase();
}

/**
 * Formats an unreachable duration for an offline Computer header (e.g., `"Offline 12 min"`).
 */
export function formatOfflineDuration(
  lastSeenAtMs: number | null | undefined,
  nowMs: number,
): string {
  if (
    lastSeenAtMs === null ||
    lastSeenAtMs === undefined ||
    !Number.isFinite(lastSeenAtMs) ||
    lastSeenAtMs <= 0
  ) {
    return "Offline";
  }
  const diffMs = Math.max(0, nowMs - lastSeenAtMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Offline <1 min";
  if (mins < 60) return `Offline ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Offline ${hours}h`;
  const days = Math.floor(hours / 24);
  return `Offline ${days}d`;
}

/**
 * Formats a 6-digit approval verification code as `123-456`.
 */
export function formatApprovalCode(code: string | undefined): string | null {
  if (!code) return null;
  const digits = code.replace(/[^A-Za-z0-9]/g, "");
  if (digits.length === 0) return null;
  if (digits.length === 6) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  return digits;
}

/**
 * Resolves the inline status badge/text for a Computer group header (`SIGO-1105`).
 *
 * Rules:
 * - Online local computer (`isSelf && online && freshness !== "syncing"`): no dot, no status text.
 * - Syncing / connecting: `"Syncing"`.
 * - Refused: `"Unable to access"` + Retry.
 * - Pending approval: approval code (or `"Approval required"`).
 * - Cloud states: `"Sleeping"`, `"Waking..."`, `"Running"`.
 * - Offline: `"Offline N min"` (or `"Offline"`) + Retry when remote.
 */
export function resolveComputerStatusInfo(
  computer: ComputerGroupSliceVm,
  options?: {
    readonly verificationCode?: string;
    readonly nowMs?: number;
  },
): ComputerStatusInfo {
  const status = computer.status.trim().toLowerCase();
  const freshness = computer.freshness.trim().toLowerCase();

  if (status === "refused") {
    return {
      label: "Unable to access",
      tone: "danger",
      showRetry: true,
      offlineVisual: true,
    };
  }

  if (status === "pending_approval") {
    const formattedCode = formatApprovalCode(options?.verificationCode);
    const label = formattedCode
      ? `Approve ${formattedCode}`
      : computer.statusMessage.trim() || "Approval required";
    return {
      label,
      tone: "attention",
      showRetry: false,
      offlineVisual: true,
    };
  }

  if (status === "sleeping" || status === "hibernated") {
    return {
      label: "Sleeping",
      tone: "subtle",
      showRetry: true,
      offlineVisual: true,
    };
  }

  if (status === "waking" || status === "starting") {
    return {
      label: "Waking...",
      tone: "subtle",
      showRetry: false,
      offlineVisual: false,
    };
  }

  if (status === "connecting" || freshness === "syncing") {
    return {
      label: "Syncing",
      tone: "subtle",
      showRetry: false,
      offlineVisual: false,
    };
  }

  if (!computer.online || status === "offline") {
    return {
      label: formatOfflineDuration(computer.lastSeenAtMs, options?.nowMs ?? Date.now()),
      tone: "subtle",
      showRetry: !computer.isSelf,
      offlineVisual: true,
    };
  }

  if (status === "running" && !computer.isSelf) {
    return {
      label: "Running",
      tone: "done",
      showRetry: false,
      offlineVisual: false,
    };
  }

  // Online local computer (or online remote computer in normal state): keep header quiet.
  return {
    label: null,
    tone: "subtle",
    showRetry: false,
    offlineVisual: false,
  };
}

/**
 * Formats a linked worktree row label per `DeskShell.dc.html`:
 * if `displayName` matches the last segment of `branch`, show the full `branch`;
 * otherwise show `displayName`.
 */
export function formatWorktreeLabel(space: SidebarSpaceSliceVm): string {
  const branch = space.branch?.trim() ?? "";
  const name = space.displayName.trim();
  if (branch.length > 0) {
    const tail = branch.split("/").pop() ?? "";
    if (tail.length > 0 && tail === name) {
      return branch;
    }
  }
  return name.length > 0 ? name : branch || "Worktree";
}

/**
 * Formats the monospace behind-remote count (`↓N`), or `null` when up to date.
 */
export function formatBehindCount(behind: number | null | undefined): string | null {
  if (behind === null || behind === undefined || behind <= 0) return null;
  return `↓${behind}`;
}

/**
 * Returns the visible non-default branch name for a main Space row (hides `main` / `master`).
 */
export function visibleSpaceBranch(space: SidebarSpaceSliceVm): string | null {
  const branch = space.branch?.trim() ?? "";
  if (branch.length === 0 || space.isDefaultBranch) return null;
  if (branch === "main" || branch === "master") return null;
  return branch;
}

/**
 * Returns true when the given Space is backed by a Git checkout (enabling New Worktree).
 */
export function isGitCheckoutSpace(space: SidebarSpaceSliceVm | undefined): boolean {
  if (!space) return false;
  return Boolean((space.checkoutPath && space.checkoutPath.trim().length > 0) || space.branch);
}

/**
 * Computes elbow-guide tree metadata for a Computer's Space list so linked worktree rows
 * know whether to draw a vertical continuation line to a subsequent nested sibling.
 */
export function computeSpaceTreeMeta(
  spaces: readonly SidebarSpaceSliceVm[],
): readonly SpaceRenderMeta[] {
  return spaces.map((space, index) => {
    if (!space.nested) {
      return { space, hasNextSibling: false };
    }
    const next = spaces[index + 1];
    const hasNextSibling = Boolean(
      next && next.nested && next.parentSpaceId === space.parentSpaceId,
    );
    return { space, hasNextSibling };
  });
}

/**
 * Resolves the label shown on the Computer filter pill in the Spaces header.
 */
export function resolveFilterButtonLabel(
  slice: SidebarSpacesSliceVm,
  allComputers?: readonly ComputerFilterOption[],
): string {
  if (slice.filter === "this") return "This computer";
  if (slice.filter === "all") return "All computers";
  const fromAll = allComputers?.find((c) => c.environmentId === slice.filter);
  if (fromAll) return fromAll.name;
  const fromSlice = slice.computers.find((c) => c.environmentId === slice.filter);
  if (fromSlice) return fromSlice.name;
  return "All computers";
}

/**
 * Builds native `NSMenu` entries for the Spaces Computer filter (`SIGO-1105`).
 */
export function buildComputerFilterMenuItems(
  computers: readonly ComputerFilterOption[],
  currentFilter: string,
  onSelect: (filter: string) => void,
): DesktopMenuEntry[] {
  const items: DesktopMenuEntry[] = [
    {
      id: "filter-this",
      label: "This computer",
      checked: currentFilter === "this",
      onSelect: () => onSelect("this"),
    },
    {
      id: "filter-all",
      label: "All computers",
      checked: currentFilter === "all",
      onSelect: () => onSelect("all"),
    },
  ];
  if (computers.length > 0) {
    items.push({ type: "separator" });
    for (const comp of computers) {
      items.push({
        id: `filter-env-${comp.environmentId}`,
        label: comp.isSelf ? `${comp.name} (This computer)` : comp.name,
        checked: currentFilter === comp.environmentId,
        onSelect: () => onSelect(comp.environmentId),
      });
    }
  }
  return items;
}

/**
 * Builds native `NSMenu` entries for right-clicking a Space row (`SIGO-1105`).
 */
export function buildSpaceContextMenuItems(
  space: SidebarSpaceSliceVm,
  computer: ComputerGroupSliceVm,
  actions: {
    readonly onRename: () => void;
    readonly onOpenInFinder: (path: string) => void;
  },
): DesktopMenuEntry[] {
  const localPath = (space.checkoutPath ?? space.folder).trim();
  const canOpenInFinder = computer.isSelf && localPath.length > 0;
  return [
    {
      id: "space-rename",
      label: "Rename",
      icon: "pencil",
      onSelect: actions.onRename,
    },
    canOpenInFinder
      ? {
          id: "space-open-in-finder",
          label: "Open in Finder",
          icon: "folder-open",
          onSelect: () => actions.onOpenInFinder(localPath),
        }
      : null,
  ];
}

/**
 * Formats the status description for a Remote machine (`hc machine`) entry under its host Computer.
 */
export function resolveRemoteMachineNotice(machine: RemoteMachineGroupSliceVm): {
  readonly label: string;
  readonly showNewSpace: boolean;
} {
  if (!machine.online) {
    const reason = machine.why?.trim() || machine.state.trim() || "Disconnected";
    return { label: reason, showNewSpace: false };
  }
  if (machine.terminalCount === 0) {
    return { label: "No Spaces yet", showNewSpace: true };
  }
  return { label: "", showNewSpace: true };
}

/**
 * Helper to extract filter options and verification code lookup from optional `ComputersSnapshot`.
 */
export function buildComputerLookup(
  computers: readonly ComputerEntrySnapshot[] | undefined,
  sliceComputers: readonly ComputerGroupSliceVm[],
): {
  readonly filterOptions: readonly ComputerFilterOption[];
  readonly verificationCodes: ReadonlyMap<string, string>;
} {
  const verificationCodes = new Map<string, string>();
  const source = computers && computers.length > 0 ? computers : sliceComputers;
  const filterOptions: ComputerFilterOption[] = source.map((c) => ({
    environmentId: c.environmentId,
    name: c.name,
    isSelf: c.isSelf,
  }));
  if (computers) {
    for (const comp of computers) {
      if (comp.verificationCode.length > 0) {
        verificationCodes.set(comp.environmentId, comp.verificationCode);
      }
    }
  }
  return { filterOptions, verificationCodes };
}
