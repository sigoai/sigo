// SIGO-201: Sidebar grouping and machine status now live in @sigo/layout/client so the web and
// mobile clients read the same Space projection. Keep this module as the web workbench's import
// point while the rules themselves have one home.
export {
  computerSpaces,
  groupSpaces,
  machineStatusText,
  parseLayoutView,
  spaceOrder,
  spaceRepository,
  type ComputerSpace,
  type LayoutView,
  type SpaceMachine,
  type SpaceRepository,
} from "@sigo/layout/client";
