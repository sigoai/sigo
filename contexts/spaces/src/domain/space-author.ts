// Space author display resolution (ADR-0052): active members keep their Account name; anyone no longer in
// `space_memberships` displays as `Former member` on comments and decisions without storing separate state.

/** Display name for a person who left or was removed from a Space. */
export const FORMER_MEMBER_LABEL = "Former member" as const;

export interface SpaceAuthor {
  readonly name: string;
  readonly former: boolean;
}

type NamedMember = { readonly accountId: string; readonly name: string };

/**
 * Resolves an author Account id against the Space's active members. Returns `{ name, former: false }` when the Account
 * is still an active member, or `{ name: "Former member", former: true }` once they have left or been removed.
 */
export function resolveSpaceAuthor(
  accountId: string | null | undefined,
  activeMembers: readonly NamedMember[] | ReadonlyMap<string, { readonly name: string }>,
): SpaceAuthor {
  if (!accountId) return { name: FORMER_MEMBER_LABEL, former: true };
  const found =
    "get" in activeMembers
      ? activeMembers.get(accountId)
      : activeMembers.find((member) => member.accountId === accountId);
  return found ? { name: found.name, former: false } : { name: FORMER_MEMBER_LABEL, former: true };
}
