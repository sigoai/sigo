export {
  alwaysAllowSpaceEntitlement,
  type SpaceEntitlement,
} from "./application/space-entitlement.ts";
export {
  noOpSpaceMembershipEffects,
  ZERO_MEMBER_IMPACT,
  type MemberDemotedInput,
  type MemberDepartingInput,
  type SpaceMembershipEffects,
} from "./application/space-membership-effects.ts";
export {
  handleSpacesRequest,
  spacesRouter,
  type SpacesContext,
} from "./application/spaces-router.ts";
export { resolveSpaceAuthors, type MemberProfiles } from "./infrastructure/member-store.ts";
export { purgeAccountSpaces, purgeExpiredSpaces } from "./infrastructure/space-deletion-store.ts";
export {
  findSpace,
  listSpaces,
  type SpacesDatabase,
  type WriteContext,
} from "./infrastructure/space-queries.ts";
export { createSpace, type CreateSpaceResult } from "./infrastructure/space-store.ts";
