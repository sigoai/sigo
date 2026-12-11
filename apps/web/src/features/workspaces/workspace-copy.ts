import {
  isValidWorkspaceKey,
  MAX_WORKSPACES_PER_OWNER,
  WORKSPACE_ERROR_CODES,
  type Workspace,
} from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";

// UI copy shared by the Workspace dialogs and settings: Workspace key validation and the messages for typed Workspace errors.

/** The Workspace key format rule as the UI states it. */
export const WORKSPACE_KEY_RULE = "2–5 letters, A–Z.";

/** Help under the Workspace key in Workspace settings: the rule and what renaming the key does. */
export const WORKSPACE_KEY_HELP = `${WORKSPACE_KEY_RULE} Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working.`;

export type WorkspaceKeyProblem = "invalid" | "taken";

/** Keys of the Workspaces the Account owns, except `exceptId`: the keys a new or renamed key must not reuse. */
export function ownedWorkspaceKeys(
  workspaces: readonly Workspace[],
  exceptId?: string,
): Set<string> {
  return new Set(
    workspaces.filter(({ id, role }) => id !== exceptId && role === "owner").map(({ key }) => key),
  );
}

/**
 * What is wrong with `key` as a key for one of the Account's Workspaces, judged locally from its owned keys and the last key
 * the server reported taken (deleted Workspaces and former keys are only known to the server).
 */
export function workspaceKeyProblem(
  key: string,
  ownedKeys: ReadonlySet<string>,
  serverTaken: string | undefined,
): WorkspaceKeyProblem | undefined {
  if (!isValidWorkspaceKey(key)) return "invalid";
  if (ownedKeys.has(key) || key === serverTaken) return "taken";
  return undefined;
}

export function workspaceKeyProblemMessage(problem: WorkspaceKeyProblem, key: string): string {
  return problem === "invalid"
    ? `Use ${WORKSPACE_KEY_RULE}`
    : `You already use ${key} for another Workspace or as a former key.`;
}

export type WorkspaceAction =
  | "create"
  | "change"
  | "delete"
  | "restore"
  | "role"
  | "remove"
  | "leave"
  | "transfer";

const GERUND: Record<WorkspaceAction, string> = {
  create: "Creating",
  change: "Changing",
  delete: "Deleting",
  restore: "Restoring",
  role: "Changing roles in",
  remove: "Removing members from",
  leave: "Leaving",
  transfer: "Transferring ownership of",
};

const FALLBACK: Record<WorkspaceAction, string> = {
  create: "Could not create the Workspace. Try again.",
  change: "Could not save the change. Try again.",
  delete: "Could not delete the Workspace. Try again.",
  restore: "Could not restore the Workspace. Try again.",
  role: "Could not change this role. Try again.",
  remove: "Could not remove this member. Try again.",
  leave: "Could not leave this Workspace. Try again.",
  transfer: "Could not update ownership transfer. Try again.",
};

const ERROR_COPY: Partial<Record<string, (action: WorkspaceAction) => string>> = {
  [WORKSPACE_ERROR_CODES.notFound]: () => "This Workspace no longer exists.",
  [WORKSPACE_ERROR_CODES.limitReached]: (action) =>
    action === "restore"
      ? `You already have ${MAX_WORKSPACES_PER_OWNER} Workspaces. Delete one before restoring another.`
      : `You have reached the limit of ${MAX_WORKSPACES_PER_OWNER} Workspaces. Delete one to create another.`,
  [WORKSPACE_ERROR_CODES.joinLimitReached]: (action) =>
    action === "role"
      ? "This person needs to upgrade to become a Member."
      : "You have reached your plan limit for joining Workspaces as a Member.",
  [WORKSPACE_ERROR_CODES.entitlementRequired]: (action) =>
    `${GERUND[action]} Workspaces needs a subscription on this Service.`,
  [WORKSPACE_ERROR_CODES.ownerOnly]: (action) =>
    action === "delete"
      ? "Only the Workspace Owner can delete this Workspace."
      : action === "remove"
        ? "Only the Workspace Owner can remove members."
        : action === "role"
          ? "Only the Workspace Owner can change roles."
          : action === "transfer"
            ? "Only the Workspace Owner can transfer ownership."
            : "Only the Workspace Owner can change this Workspace.",
  [WORKSPACE_ERROR_CODES.guestReadOnly]: () =>
    "Guests can view, comment, and review, but can’t change this Workspace.",
  [WORKSPACE_ERROR_CODES.versionConflict]: () =>
    "This Workspace was changed somewhere else. Check it and try again.",
  [WORKSPACE_ERROR_CODES.restoreExpired]: () => "The restore window for this Workspace has ended.",
  [WORKSPACE_ERROR_CODES.ownerCannotLeave]: () =>
    "The Workspace Owner can’t leave or be removed. Transfer ownership or delete the Workspace instead.",
  [WORKSPACE_ERROR_CODES.ownerRoleImmutable]: () =>
    "The Workspace Owner’s role can only change through ownership transfer.",
  [WORKSPACE_ERROR_CODES.invalidReassignTarget]: () =>
    "Open Tasks can only be reassigned to an active member who can edit.",
  [WORKSPACE_ERROR_CODES.invalidTransferTarget]: () =>
    "Ownership can only be transferred to an active Member.",
  [WORKSPACE_ERROR_CODES.transferAlreadyPending]: () =>
    "This Workspace already has a pending ownership transfer.",
  [WORKSPACE_ERROR_CODES.transferNotPending]: () => "This ownership transfer is no longer pending.",
};

/** What to tell the person when `action` failed with `error`. */
export function workspaceFailureMessage(error: unknown, action: WorkspaceAction): string {
  const code = workspaceErrorCode(error);
  const copy = code === undefined ? undefined : ERROR_COPY[code];
  return copy ? copy(action) : FALLBACK[action];
}
