import type { LocalCoreStatus } from "@sigo/environment/contract";
import type { LayoutView } from "@sigo/layout/client";
import {
  newWorktreeSchema,
  type LayoutIntent,
  type LayoutNode,
  type NewWorktree,
  type TerminalPlacement,
} from "@sigo/layout/contract";
import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer } from "./computers.ts";
import { cwdInWorktree, worktreeName } from "./worktree-rows.ts";

// Pure logic for the New terminal dialog (DeskNewTerminal, ADR-0008): target selection, run presets, placement, and building the create-terminal intent.

/** Target computer: after signing in on desktop, can be any online computer on the Account (F6b); on Web, only the current computer. */
export interface TargetComputer {
  environmentId: string;
  name: string;
}

/** Computer option in the dialog: name, cores list, and optional local core status (used for reconciliation after unknown outcome). */
export interface DialogComputer extends TargetComputer {
  cores: TerminalDirectory["cores"];
  coreStatus?: LocalCoreStatus | undefined;
}

/**
 * Computers selectable in the dialog: the main-stage computer first (using its latest directory),
 * followed by other online computers from the sidebar that have a readable directory and cores.
 * Computers pending approval, rejected, or offline are omitted since they will not accept layout intents from this device.
 */
export function dialogComputers(
  current: TerminalDirectory,
  computers: readonly Computer[],
): DialogComputer[] {
  const listed = computers.find(({ environmentId }) => environmentId === current.environmentId);
  const others = computers.flatMap(({ environmentId, name, status, directory }) =>
    environmentId !== current.environmentId && status === "online" && directory?.cores.length
      ? [
          {
            environmentId,
            name,
            cores: directory.cores,
            ...(directory.coreStatus && { coreStatus: directory.coreStatus }),
          },
        ]
      : [],
  );
  return [
    {
      environmentId: current.environmentId,
      name: listed?.name || current.name || "This computer",
      cores: current.cores,
      ...(current.coreStatus && { coreStatus: current.coreStatus }),
    },
    ...others,
  ];
}

/** An option under "Where": a worktree of a Space on a computer; if the Space has no repository, a single entry in the Environment user's home directory. */
export interface TerminalTarget {
  /** Local option key (computer, core, Space, worktree) for UI use only. */
  key: string;
  environmentId: string;
  /** Computer name, first segment of the breadcrumb. */
  computer: string;
  coreId: string;
  spaceId: string;
  spaceName: string;
  /** Worktree identifier provided by the Environment (worktree path in the repository projection); null when there is no repository. */
  worktree: string | null;
  /** Worktree directory name; undefined when there is no repository. */
  worktreeName: string | undefined;
  /** Current branch of the worktree (short commit hash on detached HEAD); undefined when there is no repository. */
  branch: string | undefined;
}

/** All targets across all Spaces on a computer: one entry per worktree for Spaces with a repository (main worktree first), or one entry for Spaces without one. */
export function terminalTargets(
  computer: TargetComputer,
  spaces: readonly ComputerSpace[],
): TerminalTarget[] {
  const { environmentId, name: computerName } = computer;
  return spaces.flatMap(({ coreId, spaceId, name, repository }): TerminalTarget[] => {
    const base = { environmentId, computer: computerName, coreId, spaceId, spaceName: name };
    const prefix = `${environmentId}\n${coreId}\n${spaceId}\n`;
    if (!repository?.worktrees.length)
      return [
        {
          ...base,
          key: prefix,
          worktree: null,
          worktreeName: undefined,
          branch: undefined,
        },
      ];
    return repository.worktrees.map((worktree) => ({
      ...base,
      key: prefix + worktree.path,
      worktree: worktree.path,
      worktreeName: worktreeName(worktree.path),
      branch: worktree.branch ?? worktree.head ?? undefined,
    }));
  });
}

/** Location when opening the dialog: Space on the main-stage computer, plus the focused pane terminal's cwd. */
export interface CurrentPlace {
  environmentId: string;
  coreId: string;
  spaceId: string;
  cwd?: string | undefined;
}

function samePlace(
  a: { environmentId: string; coreId: string; spaceId: string },
  b: { environmentId: string; coreId: string; spaceId: string },
) {
  return a.environmentId === b.environmentId && a.coreId === b.coreId && a.spaceId === b.spaceId;
}

/**
 * Default target when opening the dialog: the worktree containing the focused pane terminal's cwd
 * within the current Space; falls back to the first entry in that Space (main worktree) if outside
 * any worktree, or the first entry overall (main-stage computer first) when there is no current Space.
 */
export function defaultTarget(
  targets: readonly TerminalTarget[],
  current: CurrentPlace | undefined,
): TerminalTarget | undefined {
  const inSpace = current ? targets.filter((target) => samePlace(target, current)) : [];
  const cwd = current?.cwd;
  return (
    (cwd ? inSpace.find(({ worktree }) => worktree && cwdInWorktree(cwd, worktree)) : undefined) ??
    inSpace[0] ??
    targets[0]
  );
}

export const RUN_PRESETS = [
  { id: "claude", label: "claude", command: "claude" },
  { id: "codex", label: "codex", command: "codex" },
  { id: "opencode", label: "opencode", command: "opencode" },
  { id: "shell", label: "shell", command: "" },
] as const;
export type RunPresetId = (typeof RUN_PRESETS)[number]["id"];

export function isRunPresetId(value: unknown): value is RunPresetId {
  return RUN_PRESETS.some(({ id }) => id === value);
}

/** Selects a preset when the command input matches its command verbatim; editing to anything else becomes a custom command with none selected. */
export function presetOf(command: string): RunPresetId | undefined {
  const trimmed = command.trim();
  return RUN_PRESETS.find((preset) => preset.command === trimmed)?.id;
}

export type PlacementChoice = "tab" | "right" | "down";

/** Focused pane: splitting applies only to the focused pane in the current tab of the current Space on the main-stage computer. */
export interface FocusedPane {
  environmentId: string;
  coreId: string;
  spaceId: string;
  tabId: string;
  paneId: string;
}

/** Whether the selected target can be split: target must be in the focused pane's Space (same computer). */
export function canSplit(target: TerminalTarget | undefined, focused: FocusedPane | undefined) {
  return Boolean(target && focused && samePlace(target, focused));
}

/** Builds a create-terminal intent; returns undefined when splitting is requested but the focused pane is not in that Space. */
export function createTerminalIntent({
  id,
  target,
  placement,
  focused,
  command,
  name,
  newWorktree,
}: {
  id: string;
  target: TerminalTarget;
  placement: PlacementChoice;
  focused: FocusedPane | undefined;
  command: string;
  name: string;
  /** New worktree to create (branched from the target worktree's HEAD); cannot be created when target has no repository. */
  newWorktree?: NewWorktree | undefined;
}): Extract<LayoutIntent, { kind: "create-terminal" }> | undefined {
  if (newWorktree && target.worktree === null) return undefined;
  let where: TerminalPlacement;
  if (placement === "tab") where = { kind: "tab", spaceId: target.spaceId };
  else if (focused && canSplit(target, focused))
    where = {
      kind: "split",
      spaceId: focused.spaceId,
      tabId: focused.tabId,
      paneId: focused.paneId,
      direction: placement,
    };
  else return undefined;
  const trimmed = command.trim();
  const task = name.trim();
  return {
    kind: "create-terminal",
    id,
    placement: where,
    run: trimmed ? { kind: "command", command: trimmed } : { kind: "shell" },
    worktree: target.worktree,
    ...(newWorktree && { newWorktree }),
    ...(task && { name: task }),
  };
}

/** Draft for a new worktree: name is required; branch defaults to name when left blank. */
export interface WorktreeDraft {
  name: string;
  branch: string;
}

/**
 * Validates the worktree draft: returns the newWorktree payload to send, or an error message for the
 * user. Coarse name and branch checks match the online schema; the Environment performs the final
 * check with `git check-ref-format --branch`.
 */
export function parseWorktreeDraft(
  draft: WorktreeDraft,
): { newWorktree: NewWorktree } | { problem: string } {
  const name = draft.name.trim();
  const branch = draft.branch.trim() || name;
  if (!name) return { problem: "Enter a name for the new worktree." };
  const parsed = newWorktreeSchema.safeParse({ name, branch });
  if (parsed.success) return { newWorktree: parsed.data };
  return parsed.error.issues.some(({ path }) => path[0] === "name")
    ? { problem: WORKTREE_FAILURES.invalid_worktree_name }
    : { problem: WORKTREE_FAILURES.invalid_branch };
}

/** Error messages for rejection codes when the Environment refuses terminal creation (Host daemon WORKTREE_REJECTIONS). */
export const WORKTREE_FAILURES = {
  invalid_worktree: "This worktree no longer exists. Choose another one.",
  invalid_worktree_name:
    "Worktree name must use lowercase letters, numbers, -, and _ (up to 32 characters).",
  invalid_branch: "Invalid branch name. Try another one.",
  worktree_exists:
    "A worktree directory or branch with that name already exists. Choose another name.",
  worktree_failed: "Could not create worktree. Please try again.",
} as const;

export function worktreeFailure(code: unknown): string | undefined {
  return Object.entries(WORKTREE_FAILURES).find(([key]) => key === code)?.[1];
}

/**
 * Error messages when the target computer rejects terminal creation from this device (Host daemon
 * control_denied, expired sessions, and desktop main-process forwarding access failures).
 */
const ACCESS_FAILURES: Readonly<Record<string, string>> = {
  control_denied: "This computer does not allow this device to create terminals.",
  session_required: "This computer does not allow this device to create terminals.",
  approval_pending:
    "This computer has not approved this device yet. Approve it before creating terminals.",
  approval_denied: "This computer rejected this device.",
  device_revoked: "This computer revoked this device.",
  grant_rejected: "This computer rejected this device.",
  not_in_account: "This computer is no longer in your account.",
  computer_unreachable: "Could not reach this computer. Try again later.",
};

/** User-facing error message when terminal creation is rejected; returns undefined for unknown codes (dialog falls back to generic failure copy). */
export function createFailure(code: unknown): string | undefined {
  if (typeof code !== "string") return undefined;
  return (
    worktreeFailure(code) ??
    (Object.hasOwn(ACCESS_FAILURES, code) ? ACCESS_FAILURES[code] : undefined)
  );
}

/** Pending creation intent retained for reconciliation when a write receipt is lost (SIGO-260). */
export interface PendingTerminalCreation {
  readonly requestSeq: number;
  readonly startedGeneration: number | undefined;
  readonly baselineSyncedAt?: number | undefined;
  readonly knownAddresses: readonly string[];
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
  readonly tabId: string | undefined;
  readonly paneId: string;
  readonly name: string | undefined;
  readonly layoutVersion: number;
}

export type TerminalCreationReconciliation =
  | { readonly status: "checking" }
  | {
      readonly status: "found_in_layout";
      readonly paneId: string;
      readonly tabId: string | undefined;
      readonly address: string | undefined;
    }
  | {
      readonly status: "found_in_directory";
      readonly address: string;
      readonly title: string;
    }
  | { readonly status: "not_found" };

function findPaneInNode(node: LayoutNode, paneId: string): LayoutNode | undefined {
  if (node.type === "block") return node.id === paneId ? node : undefined;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const matched = findPaneInNode(child, paneId);
    if (matched) return matched;
  }
  return undefined;
}

/**
 * Reconciles an outcome-unknown create-terminal request against the recovered shared directory and
 * shared layout (SIGO-260):
 * 1. Target `paneId` already appears in the shared layout -> `found_in_layout` (can open directly, do not resend);
 * 2. A terminal not present before the request appears in the target `core` directory -> `found_in_directory` (`terminal.run` succeeded, block duplicate creation);
 * 3. Connection not yet recovered or no fresh directory snapshot since entering unknown state -> `checking`;
 * 4. Still no match after reconnecting and syncing a fresh directory snapshot -> `not_found` (user decides whether to retry).
 */
export function reconcileTerminalCreation(
  pending: PendingTerminalCreation,
  input: {
    directoryCore: TerminalDirectory["cores"][number] | undefined;
    layout: LayoutView | undefined;
    coreStatus: LocalCoreStatus | undefined;
    directorySyncedAfterUnknown: boolean;
  },
): TerminalCreationReconciliation {
  for (const space of input.layout?.value?.spaces ?? []) {
    if (space.id !== pending.spaceId) continue;
    for (const tab of space.tabs) {
      const pane = findPaneInNode(tab.root, pending.paneId);
      if (pane) {
        return {
          status: "found_in_layout",
          paneId: pending.paneId,
          tabId: tab.id,
          address: pane.content?.terminal,
        };
      }
    }
  }

  const known = new Set(pending.knownAddresses);
  const added = (input.directoryCore?.terminals ?? []).filter(
    (terminal) => !known.has(terminal.terminalId),
  );
  if (added.length > 0) {
    const matched =
      (pending.name
        ? added.find(
            (terminal) => terminal.title === pending.name || terminal.name === pending.name,
          )
        : undefined) ??
      added.find((terminal) => terminal.state === "live") ??
      added[0];
    if (matched) {
      return {
        status: "found_in_directory",
        address: matched.terminalId,
        title: matched.title || matched.name || matched.terminalId,
      };
    }
  }

  const connected = !input.coreStatus || input.coreStatus.state === "connected";
  const fresh =
    (!input.coreStatus || input.coreStatus.freshness === "fresh") &&
    (!input.directoryCore?.freshness || input.directoryCore.freshness === "fresh");
  if (!connected || !fresh || !input.directorySyncedAfterUnknown) {
    return { status: "checking" };
  }
  return { status: "not_found" };
}

/**
 * Rejects stale late create receipts: accepts only when still on the same request, not in
 * outcome-unknown reconciliation, and the session generation has not advanced.
 */
export function shouldAcceptCreateReceipt(
  activeRequestSeq: number,
  receiptRequestSeq: number,
  activeGeneration: number | undefined,
  startedGeneration: number | undefined,
  hasPendingUnknown: boolean,
): boolean {
  if (receiptRequestSeq !== activeRequestSeq) return false;
  if (hasPendingUnknown) return false;
  if (
    startedGeneration !== undefined &&
    activeGeneration !== undefined &&
    activeGeneration !== startedGeneration
  ) {
    return false;
  }
  return true;
}
