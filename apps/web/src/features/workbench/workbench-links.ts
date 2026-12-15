import { COMPUTER_BROWSER_ROUTE, spaceBrowserSearch } from "@sigo/environment/contract";
import { z } from "zod";

import { explainerSearchSchema } from "../explainers/explainer-links.ts";
import { workspaceBrowserSearchSchema } from "../workspaces/workspaces-links.ts";

// Search schema and in-app links for the Environment workbench `/computers/$environmentId`. Sidebar Space selection, Inbox, Cmd+K,
// and My computers all pass route params from here to router `Link` / `navigate`, while root retainSearchParams preserves `service`.
// Terminal bookmarks enter through a nested child route (see ../terminals/terminal-links.ts).

/** Search ID: all-digit query values are parsed as numbers by search, so coerce back to string before validating. */
export const searchId = z
  .preprocess(
    (value) => (typeof value === "number" || typeof value === "boolean" ? String(value) : value),
    z.string().min(1).max(256),
  )
  .optional()
  .catch(undefined);

/**
 * `space` + `core`: active Space in the main area and its core. `workspaces` opens the shared
 * Workspaces view over the main area: a Workspace id, or `open` for the first Workspace, and `workspaceSettings` the
 * Workspace settings page open over it (see ../workspaces/workspaces-links.ts).
 * Drop invalid values and fall back to the default workbench view instead of blanking.
 */
export const workbenchSearchSchema = z.object({
  space: searchId,
  core: searchId,
  ...workspaceBrowserSearchSchema.shape,
  ...explainerSearchSchema.shape,
});
export type WorkbenchSearch = z.infer<typeof workbenchSearchSchema>;

const WORKBENCH = COMPUTER_BROWSER_ROUTE;

/** Workbench for a computer (sidebar picks the first Space if omitted); Settings back button preserves the prior Space. */
export function workbenchLink(
  environmentId: string,
  space?: { core?: string | undefined; space?: string | undefined },
) {
  return {
    to: WORKBENCH,
    params: { environmentId },
    search: {
      ...(space?.core && { core: space.core }),
      ...(space?.space && { space: space.space }),
    },
  };
}

/** Specific Space on a computer. */
export function spaceLink(environmentId: string, coreId: string, spaceId: string) {
  return { to: WORKBENCH, params: { environmentId }, search: spaceBrowserSearch(coreId, spaceId) };
}
