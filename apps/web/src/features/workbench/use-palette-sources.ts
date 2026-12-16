import {
  authorizeOwners,
  itemRefKey,
  mergePaletteItems,
  type IsOwnerAuthorized,
  type ItemRefOf,
  type PaletteItem,
  type PaletteMemory,
  type Scope,
} from "@sigo/commands";

import { useAccessTokensAvailable } from "../access-tokens/use-access-tokens.ts";
import { useDocumentSearchSource } from "../documents/index.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { useExplainerSearch } from "../explainers/explainer-discovery.tsx";
import { explainerMatchLink } from "../explainers/explainer-links.ts";
import { canUseWebLease } from "../security/access-scopes.ts";
import { settingsPaletteItems, settingsSections } from "../settings/settings-links.ts";
import {
  useTaskLabelPaletteSource,
  useTaskPaletteSource,
  useTaskSearchSource,
} from "../tasks/index.ts";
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
  /** Computers in the current search scope; items require current Access. */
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
  readonly explainerLinkFor: (
    ref: ItemRefOf<"explainer">,
  ) => ReturnType<typeof explainerMatchLink> | undefined;
  readonly bot: ComputerPaletteSource["bot"];
  readonly inside: ComputerPaletteSource["inside"];
}

export function usePaletteSources(input: PaletteSourcesInput): PaletteSources {
  const { open, computers, query, scope, accountId, memory } = input;
  const computerItems = useComputerPaletteItems(computers, open);
  const tasks = useTaskPaletteSource(open);
  const workspaceItems = useWorkspacePaletteItems();
  // Settings pages this shell shows, the same list as the Settings dialog navigation.
  const local = useWorkbench().localEnvironmentId !== undefined;
  const tokens = useAccessTokensAvailable();
  const memberships = useCachedWorkspaceMembershipList();
  // Tasks and Documents of Workspaces (local MiniSearch offline + remote FTS5/Task search while typing).
  const labelSearch = useTaskLabelPaletteSource({ open, query, scope, accountId });
  const taskSearch = useTaskSearchSource({ open, query, scope, accountId, memory });
  const explainerAccess = useExplainerAccess();
  const explainerAccount = explainerAccess.enabled ? explainerAccess.accountId : undefined;
  const explainerScope = !scope || (scope.kind === "items" && scope.itemKind === "explainer");
  const explainerSearch = useExplainerSearch(explainerAccess, open && explainerScope ? query : "");
  const explainers: PaletteItem[] = explainerAccount
    ? explainerSearch.hits.map((hit, position) => ({
        ref: { kind: "explainer", accountId: explainerAccount, explainerId: hit.id },
        title: hit.title,
        ...(hit.matchedIn === "body" && {
          subtitleTerms: [hit.before + hit.match + hit.after],
        }),
        searchTerms: [],
        fallbackMatch: { tier: "fuzzy", score: 1 / (position + 1) },
        primaryCommand: "open-explainer",
        enterable: false,
      }))
    : [];
  const documentSearch = useDocumentSearchSource({ open, query, scope, accountId, memory });
  // When full-text Document search matches a Document, supersede its bare title-only local entry so
  // its match snippet and body fallback ranking tier are preserved.
  const baseWorkspaceItems =
    documentSearch.matchedKeys.size > 0
      ? workspaceItems.filter((item) => !documentSearch.matchedKeys.has(itemRefKey(item.ref)))
      : workspaceItems;
  const items = open
    ? mergePaletteItems(
        [
          ...computerItems.items,
          ...tasks.items,
          ...labelSearch.items,
          ...baseWorkspaceItems,
          ...documentSearch.items,
          ...explainers,
          ...settingsPaletteItems(settingsSections({ local, tokens })),
        ],
        taskSearch.items,
      )
    : [];
  const vouchedWorkspaceIds = [
    ...new Set([
      ...taskSearch.workspaceIds,
      ...labelSearch.workspaceIds,
      ...documentSearch.workspaceIds,
    ]),
  ];
  return {
    items,
    isOwnerAuthorized: authorizeOwners({
      environmentIds: computerItems.environmentIds,
      // Until the Workspace list is cached, the search responses (checked by the service) vouch for their Workspaces.
      workspaceIds: memberships ?? vouchedWorkspaceIds,
      explainerAccountId: explainerAccount,
    }),
    boostWorkspaceId: tasks.workspaceId,
    routeKey: (taskId) => tasks.routeKey(taskId) ?? taskSearch.routeKey(taskId),
    explainerLinkFor: (ref) => {
      if (
        ref.accountId !== explainerAccount ||
        !explainerAccess.lease ||
        !canUseWebLease(explainerAccess.lease)
      )
        return undefined;
      const hit = explainerSearch.hits.find(({ id }) => id === ref.explainerId);
      return hit ? explainerMatchLink(hit, explainerAccess) : undefined;
    },
    bot: computerItems.bot,
    inside: computerItems.inside,
  };
}
