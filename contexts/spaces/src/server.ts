export {
  alwaysAllowSpaceEntitlement,
  denySpaceEntitlement,
  type SpaceEntitlement,
} from "./application/space-entitlement.ts";
export {
  handleSpacesRequest,
  spacesRouter,
  type SpacesContext,
} from "./application/spaces-router.ts";
export {
  createSpace,
  findSpace,
  listSpaces,
  purgeAccountSpaces,
  purgeExpiredSpaces,
  type CreateSpaceResult,
  type SpacesDatabase,
} from "./infrastructure/space-store.ts";
