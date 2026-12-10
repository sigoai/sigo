import {
  isValidSpaceKey,
  MAX_SPACES_PER_OWNER,
  SPACE_ERROR_CODES,
  type Space,
} from "@sigo/spaces/contract";
import { spaceErrorCode } from "@sigo/spaces/headless";

// UI copy shared by the Space dialogs and settings: Space key validation and the messages for typed Space errors.

/** The Space key format rule as the UI states it. */
export const SPACE_KEY_RULE = "2–5 letters, A–Z.";

/** Help under the Space key in Space settings: the rule and what renaming the key does. */
export const SPACE_KEY_HELP = `${SPACE_KEY_RULE} Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working.`;

export type SpaceKeyProblem = "invalid" | "taken";

/** Keys of the Spaces the Account owns, except `exceptId`: the keys a new or renamed key must not reuse. */
export function ownedSpaceKeys(spaces: readonly Space[], exceptId?: string): Set<string> {
  return new Set(
    spaces.filter(({ id, role }) => id !== exceptId && role === "owner").map(({ key }) => key),
  );
}

/**
 * What is wrong with `key` as a key for one of the Account's Spaces, judged locally from its owned keys and the last key
 * the server reported taken (deleted Spaces and former keys are only known to the server).
 */
export function spaceKeyProblem(
  key: string,
  ownedKeys: ReadonlySet<string>,
  serverTaken: string | undefined,
): SpaceKeyProblem | undefined {
  if (!isValidSpaceKey(key)) return "invalid";
  if (ownedKeys.has(key) || key === serverTaken) return "taken";
  return undefined;
}

export function spaceKeyProblemMessage(problem: SpaceKeyProblem, key: string): string {
  return problem === "invalid"
    ? `Use ${SPACE_KEY_RULE}`
    : `You already use ${key} for another Space or as a former key.`;
}

export type SpaceAction =
  | "create"
  | "change"
  | "delete"
  | "restore"
  | "role"
  | "remove"
  | "leave"
  | "transfer";

const GERUND: Record<SpaceAction, string> = {
  create: "Creating",
  change: "Changing",
  delete: "Deleting",
  restore: "Restoring",
  role: "Changing roles in",
  remove: "Removing members from",
  leave: "Leaving",
  transfer: "Transferring ownership of",
};

const FALLBACK: Record<SpaceAction, string> = {
  create: "Could not create the Space. Try again.",
  change: "Could not save the change. Try again.",
  delete: "Could not delete the Space. Try again.",
  restore: "Could not restore the Space. Try again.",
  role: "Could not change this role. Try again.",
  remove: "Could not remove this member. Try again.",
  leave: "Could not leave this Space. Try again.",
  transfer: "Could not update ownership transfer. Try again.",
};

const ERROR_COPY: Partial<Record<string, (action: SpaceAction) => string>> = {
  [SPACE_ERROR_CODES.notFound]: () => "This Space no longer exists.",
  [SPACE_ERROR_CODES.limitReached]: (action) =>
    action === "restore"
      ? `You already have ${MAX_SPACES_PER_OWNER} Spaces. Delete one before restoring another.`
      : `You have reached the limit of ${MAX_SPACES_PER_OWNER} Spaces. Delete one to create another.`,
  [SPACE_ERROR_CODES.joinLimitReached]: (action) =>
    action === "role"
      ? "This person needs to upgrade to become a Member."
      : "You have reached your plan limit for joining Spaces as a Member.",
  [SPACE_ERROR_CODES.entitlementRequired]: (action) =>
    `${GERUND[action]} Spaces needs a subscription on this Service.`,
  [SPACE_ERROR_CODES.ownerOnly]: (action) =>
    action === "delete"
      ? "Only the Space Owner can delete this Space."
      : action === "remove"
        ? "Only the Space Owner can remove members."
        : action === "role"
          ? "Only the Space Owner can change roles."
          : action === "transfer"
            ? "Only the Space Owner can transfer ownership."
            : "Only the Space Owner can change this Space.",
  [SPACE_ERROR_CODES.guestReadOnly]: () =>
    "Guests can view, comment, and review, but can’t change this Space.",
  [SPACE_ERROR_CODES.versionConflict]: () =>
    "This Space was changed somewhere else. Check it and try again.",
  [SPACE_ERROR_CODES.restoreExpired]: () => "The restore window for this Space has ended.",
  [SPACE_ERROR_CODES.ownerCannotLeave]: () =>
    "The Space Owner can’t leave or be removed. Transfer ownership or delete the Space instead.",
  [SPACE_ERROR_CODES.ownerRoleImmutable]: () =>
    "The Space Owner’s role can only change through ownership transfer.",
  [SPACE_ERROR_CODES.invalidReassignTarget]: () =>
    "Open Tasks can only be reassigned to an active member who can edit.",
  [SPACE_ERROR_CODES.invalidTransferTarget]: () =>
    "Ownership can only be transferred to an active Member.",
  [SPACE_ERROR_CODES.transferAlreadyPending]: () =>
    "This Space already has a pending ownership transfer.",
  [SPACE_ERROR_CODES.transferNotPending]: () => "This ownership transfer is no longer pending.",
};

/** What to tell the person when `action` failed with `error`. */
export function spaceFailureMessage(error: unknown, action: SpaceAction): string {
  const code = spaceErrorCode(error);
  const copy = code === undefined ? undefined : ERROR_COPY[code];
  return copy ? copy(action) : FALLBACK[action];
}
