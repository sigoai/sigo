// The words in the route of a page that more than one client reads (decision 0227). The same words for Rust are in
// `crates/sigo-types/src/page_route.rs`, and `packages/golden-vectors/vectors/navigation/pages.json` holds both to
// one table.

/** `bot` of the page whose first message makes the Bot, so it has no ID yet. */
export const FIRST_BOT = "first";

/** Ends the route of a page that Desktop returned to by itself. */
export const RESTORED = "&restored=1";

/** Search params that say what was open in a Workspace. */
export const WORKSPACE_CONTENT = [
  "tab",
  "task",
  "document",
  "project",
  "sharedExplainer",
  "taskView",
  "taskLabel",
  "taskStatus",
] as const;
