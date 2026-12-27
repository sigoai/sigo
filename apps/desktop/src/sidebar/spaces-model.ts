import type {
  ComputerEntrySnapshot,
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarSpaceSliceVm,
} from "sigo-native";

import { spaceRefKey } from "../shell/space-ref.ts";

export interface ComputerStatusInfo {
  /** Words at the right of the row, or `null` when there is nothing to say. */
  readonly label: string | null;
  /** The computer cannot be reached: its rows go quiet. */
  readonly offlineVisual: boolean;
}

export interface ComputerUpdateNotice {
  /** Which side is too old: the Computer in the row, or this app. */
  readonly side: "computer" | "app";
  readonly label: string;
  /** What to do about it, in one sentence. */
  readonly detail: string;
}

/** What to update when a Computer and this app cannot work together, or `null` when they can. */
export function resolveComputerUpdate(
  computer: Pick<ComputerGroupSliceVm, "name" | "status">,
): ComputerUpdateNotice | null {
  switch (computer.status) {
    case "update_computer":
      return {
        side: "computer",
        label: "Needs an update",
        detail: `Update Sigo on ${computer.name}`,
      };
    case "update_app":
      return {
        side: "app",
        label: "Update Sigo",
        detail: `${computer.name} has a newer Sigo. Update Sigo on this computer`,
      };
    default:
      return null;
  }
}

/** The computer in front of the person needs no name: its host name is long and says nothing new. */
export function computerName(computer: Pick<ComputerGroupSliceVm, "isSelf" | "name">): string {
  return computer.isSelf ? "This computer" : computer.name;
}

export function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").at(-1) ?? path;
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

/** What a computer's row says about its connection, or `null` when it simply works. */
export function resolveComputerStatusInfo(
  computer: ComputerGroupSliceVm,
  options?: {
    readonly verificationCode?: string;
    readonly nowMs?: number;
  },
): ComputerStatusInfo {
  const status = computer.status.trim().toLowerCase();
  const freshness = computer.freshness.trim().toLowerCase();

  const update = resolveComputerUpdate(computer);
  if (update) return { label: update.label, offlineVisual: true };

  if (status === "refused") {
    return {
      label: "Unable to access",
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
      offlineVisual: true,
    };
  }

  if (status === "sleeping" || status === "hibernated") {
    return {
      label: "Sleeping",
      offlineVisual: true,
    };
  }

  if (status === "waking" || status === "starting") {
    return {
      label: "Waking...",
      offlineVisual: false,
    };
  }

  if (status === "connecting" || freshness === "syncing") {
    return {
      label: "Syncing",
      offlineVisual: false,
    };
  }

  if (!computer.online || status === "offline") {
    return {
      label: formatOfflineDuration(computer.lastSeenAtMs, options?.nowMs ?? Date.now()),
      offlineVisual: true,
    };
  }

  // A computer that works says nothing.
  return {
    label: null,
    offlineVisual: false,
  };
}

/** Key of the Space a worktree is listed under, or `null` when it has a row of its own. */
export function listedParentKey(
  space: SidebarSpaceSliceVm,
  spaces: readonly SidebarSpaceSliceVm[],
): string | null {
  if (!space.worktree.nested || !space.parentSpaceId) return null;
  // Two cores can use the same Space id.
  const key = spaceRefKey({ ...space, spaceId: space.parentSpaceId });
  return spaces.some((other) => spaceRefKey(other) === key) ? key : null;
}

/** A Space with its worktrees after it. A worktree whose checkout is not there stands alone. */
export function groupSpaces(spaces: readonly SidebarSpaceSliceVm[]): readonly {
  readonly space: SidebarSpaceSliceVm;
  /** The Space itself first. */
  readonly members: readonly SidebarSpaceSliceVm[];
}[] {
  const parentOf = (space: SidebarSpaceSliceVm) => listedParentKey(space, spaces);
  return spaces
    .filter((space) => parentOf(space) === null)
    .map((space) => ({
      space,
      members: [space, ...spaces.filter((other) => parentOf(other) === spaceRefKey(space))],
    }));
}

/** The checkout that a worktree belongs to, or `null` when the Space is no worktree. */
export function worktreeOf(
  space: SidebarSpaceSliceVm,
  computer: Pick<ComputerGroupSliceVm, "spaces">,
): string | null {
  if (!space.worktree.linked && !space.worktree.nested) return null;
  const key = spaceRefKey({ ...space, spaceId: space.parentSpaceId ?? "" });
  return computer.spaces.find((other) => spaceRefKey(other) === key)?.displayName ?? "";
}

/**
 * Returns true when the given Space is backed by a Git checkout (enabling New Worktree).
 */
export function isGitCheckoutSpace(space: SidebarSpaceSliceVm | undefined): boolean {
  if (!space) return false;
  return Boolean((space.checkoutPath && space.checkoutPath.trim().length > 0) || space.branch);
}

/**
 * What the row of a Remote machine (`hc machine`) says, or `null` when it is online and has
 * Spaces, which stand below it.
 */
export function resolveRemoteMachineNotice(machine: RemoteMachineGroupSliceVm): {
  readonly label: string;
  readonly detail: string;
} | null {
  if (!machine.online) {
    const reason = machine.why?.trim() || machine.state.trim() || "Disconnected";
    return { label: "Offline", detail: reason };
  }
  return machine.spaceCount === 0 ? { label: "No Spaces", detail: "No Spaces" } : null;
}

/** Codes that a pending computer asks the person to compare. */
export function verificationCodes(
  computers: readonly ComputerEntrySnapshot[],
): ReadonlyMap<string, string> {
  return new Map(
    computers
      .filter((computer) => computer.verificationCode.length > 0)
      .map((computer) => [computer.environmentId, computer.verificationCode]),
  );
}

export function currentTimeMs(): number {
  return Date.now();
}

/** Unix milliseconds of `time`, which can be in Unix seconds. */
export function toUnixMs(time: number): number {
  return time < 10_000_000_000 ? time * 1000 : time;
}

/**
 * Formats a relative timestamp (e.g., `"Now"`, `"4m"`, `"1h"`, `"2d"`).
 * Accepts either Unix milliseconds or Unix seconds.
 */
export function formatRelativeTime(since: number, nowMs: number): string {
  if (!Number.isFinite(since) || since <= 0) return "";
  const mins = Math.floor(Math.max(0, nowMs - toUnixMs(since)) / 60_000);
  if (mins < 1) return "Now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
