import {
  authorizeOwners,
  mergePaletteItems,
  type IsOwnerAuthorized,
  type PaletteItem,
  type PaletteMemory,
  type Scope,
} from "@sigo/commands";

import { useAccessTokensAvailable } from "../access-tokens/use-access-tokens.ts";
import { settingsPaletteItems, settingsSections } from "../settings/settings-links.ts";
import { useTaskPaletteSource, useTaskSearchSource } from "../tasks/index.ts";
import { useWorkspacePaletteItems } from "../workspaces/workspace-palette-items.ts";
import { useCachedWorkspaceMembershipList } from "../workspaces/workspaces-api.ts";
import type { Computer } from "./computers.ts";
import { useComputerPaletteItems, type ComputerPaletteSource } from "./palette-items.ts";
import { useWorkbench } from "./workbench-context.ts";

// Every Palette item source of the Command palette (ADR-0065) in one place, so the palette component itself knows no
// item kind: a new kind adds its owning context's projection here and its primary Command in `workbench-commands.ts`.
// Local sources read caches synchronously and start no request; remote sources (account-wide Task search) only run
// while the user types. One authorization predicate built from current Access and Workspace membership gates them all.

export interface PaletteSourcesInput {
  readonly open: boolean;
  /** Every computer listed for the account; items come from those this device holds current Access to. */
  readonly computers: readonly Computer[];
  readonly query: string;
  readonly scope: Scope | undefined;
  readonly accountId: string | undefined;
  readonly memory: PaletteMemory | undefined;
}

export interface PaletteSources {
  /** Items of every source (local first, remote merged in); empty while the palette is closed. */
  readonly items: readonly PaletteItem[];
  /** Read-time authorization for items, Recent, and Favorites. */
  readonly isOwnerAuthorized: IsOwnerAuthorized;
  /** Workspace open in the window; its items get a small ranking boost. */
  readonly boostWorkspaceId: string | undefined;
  /** Route key of a Task this device knows, locally or from the current search response. */
  readonly routeKey: (taskId: string) => string | undefined;
  readonly bot: ComputerPaletteSource["bot"];
  readonly inside: ComputerPaletteSource["inside"];
}

export function usePaletteSources(input: PaletteSourcesInput): PaletteSources {
  const { open, computers, query, scope, accountId, memory } = input;
  const computerItems = useComputerPaletteItems(computers, open);
  const tasks = useTaskPaletteSource();
  const workspaceItems = useWorkspacePaletteItems();
  // Settings pages this shell shows, the same list as the Settings dialog navigation.
  const local = useWorkbench().localEnvironmentId !== undefined;
  const tokens = useAccessTokensAvailable();
  const memberships = useCachedWorkspaceMembershipList();
  // Tasks of Workspaces not open here, searched while typing (SIGO-742); opening the palette sends nothing.
  const taskSearch = useTaskSearchSource({ open, query, scope, accountId, memory });
  const items = open
    ? mergePaletteItems(
        [
          ...computerItems.items,
          ...tasks.items,
          ...workspaceItems,
          ...settingsPaletteItems(settingsSections({ local, tokens })),
        ],
        taskSearch.items,
      )
    : [];
  return {
    items,
    isOwnerAuthorized: authorizeOwners({
      environmentIds: computerItems.environmentIds,
      // Until the Workspace list is cached, the search response (checked by the service) vouches for its Workspaces.
      workspaceIds: memberships ?? taskSearch.workspaceIds,
    }),
    boostWorkspaceId: tasks.workspaceId,
    routeKey: (taskId) => tasks.routeKey(taskId) ?? taskSearch.routeKey(taskId),
    bot: computerItems.bot,
    inside: computerItems.inside,
  };
}
