export { buildComputerContextMenuItems, buildSpaceContextMenuItems } from "./sidebar-menus.ts";
export { resolveSpacePath } from "./space-path.ts";
export { SpaceRow } from "./SpaceRow.tsx";
export type { SpaceRowProps } from "./SpaceRow.tsx";
export {
  buildComputerFilterMenuItems,
  buildComputerLookup,
  computeSpaceTreeMeta,
  formatApprovalCode,
  formatBehindCount,
  formatOfflineDuration,
  formatWorktreeLabel,
  isGitCheckoutSpace,
  resolveComputerStatusInfo,
  resolveFilterButtonLabel,
  resolveRemoteMachineNotice,
  spaceInitial,
  visibleSpaceBranch,
} from "./spaces-model.ts";
export type { ComputerFilterOption, ComputerStatusInfo, SpaceRenderMeta } from "./spaces-model.ts";
export { SpacesSection } from "./SpacesSection.tsx";
export type { SpacesSectionProps } from "./SpacesSection.tsx";
