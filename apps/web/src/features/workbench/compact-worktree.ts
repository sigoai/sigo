import {
  WORKTREE_CATALOG_PATH,
  WORKTREE_ENTER_PATH,
  worktreeCatalogSchema,
  type WorktreeChoice,
  type WorktreeSource,
} from "@sigo/environment/contract";
import { worktreeReceiptSchema } from "@sigo/layout/contract";
import { createPersistedStore } from "@sigo/state";
import { queryKeys } from "@sigo/state/react";
import { queryOptions } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { z } from "zod";

import {
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

export interface CompactWorktreeSpace {
  client: EnvironmentClient;
  coreId: string;
  spaceId: string;
  spaceName: string;
  computer: string;
  source: WorktreeSource | undefined;
}

export function worktreeCatalogQuery(
  { client, coreId, spaceId, source }: CompactWorktreeSpace,
  enabled: boolean,
  branch?: string,
) {
  return queryOptions({
    queryKey: queryKeys.environment(
      environmentKey(client.target),
      "worktree-catalog",
      coreId,
      spaceId,
      source?.commonDir,
      source?.checkout,
      branch,
    ),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (branch) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        signal.throwIfAborted();
      }
      const { proof, lease } = await workbenchProof(client, "layout-read", signal);
      return worktreeCatalogSchema.parse(
        await lease.api
          .post(WORKTREE_CATALOG_PATH, {
            signal,
            json: { ...proof, coreId, spaceId, source, branch },
          })
          .json(),
      );
    },
  });
}

export async function enterWorktree(
  { client, coreId, spaceId }: CompactWorktreeSpace,
  source: WorktreeSource,
  choice: WorktreeChoice,
) {
  const { proof, lease } = await workbenchProof(client, "layout-edit");
  return worktreeReceiptSchema.parse(
    await lease.api
      .post(WORKTREE_ENTER_PATH, {
        json: { ...proof, coreId, spaceId, source, choice },
        timeout: 90_000,
      })
      .json(),
  );
}

export async function worktreeEntryProblem(error: unknown) {
  const payload =
    error instanceof HTTPError ? await error.response.json().catch(() => undefined) : undefined;
  switch (z.object({ error: z.string() }).safeParse(payload).data?.error) {
    case "invalid_branch":
      return "Enter a valid Git branch name.";
    case "invalid_worktree":
      return "This checkout is no longer available.";
    case "worktree_source_changed":
      return "The source checkout changed. Open the dialog again to use the new checkout.";
    case "worktree_exists":
      return "The target directory already exists.";
    case "worktree_state_changed":
      return "This branch changed. Review the updated action and try again.";
    case "worktree_failed":
      return "Git could not create the checkout. Try again.";
    case "control_denied":
      return "You do not have permission to open worktrees on this computer.";
    case "worktree_spawn_failed":
    case "worktree_open_failed":
      return "Could not open the worktree. Try again.";
    default:
      return "Could not confirm whether the checkout opened. Check the sidebar or retry this checkout.";
  }
}

type CheckoutScope = Pick<CompactWorktreeSpace, "coreId" | "spaceId"> & { environmentId: string };

const MAX_VISITS = 64;
const visitId = z.string().min(1).max(256);
const visitTarget = z.object({ environmentId: visitId, coreId: visitId });
const spaceVisits = z
  .array(visitTarget.extend({ spaceId: visitId, tabId: visitId }))
  .max(MAX_VISITS);
const checkoutVisits = z
  .array(visitTarget.extend({ path: z.string().min(1).max(4096) }))
  .max(MAX_VISITS);
const visitHistorySchema = z.object({ spaces: spaceVisits, checkouts: checkoutVisits });
/** Shape written before ADR-0056 renamed the local unit from Project to Space. */
const legacyVisitHistorySchema = z.object({ projects: spaceVisits, checkouts: checkoutVisits });
const WORKTREE_VISITS_KEY = "sigo:worktree-visits";

function decodeVisitHistory(raw: string): unknown {
  const value: unknown = JSON.parse(raw);
  const legacy = legacyVisitHistorySchema.safeParse(value);
  return legacy.success
    ? { spaces: legacy.data.projects, checkouts: legacy.data.checkouts }
    : value;
}

const worktreeVisitStore = createPersistedStore({
  key: { name: WORKTREE_VISITS_KEY, medium: "localStorage", retention: "device" },
  schema: visitHistorySchema,
  storage: localPreferenceStorage,
  defaultValue: { spaces: [], checkouts: [] },
  decode: decodeVisitHistory,
  register: true,
});

/** Rewrite a stored legacy `projects` history once so later reads see the current shape. */
function writeBackLegacyVisits() {
  try {
    const raw = localPreferenceStorage.getItem(WORKTREE_VISITS_KEY);
    if (raw === null || !legacyVisitHistorySchema.safeParse(JSON.parse(raw)).success) return;
    worktreeVisitStore.setState(worktreeVisitStore.getState());
  } catch {
    // Storage may be unavailable or reject the write; reads still convert the legacy shape.
  }
}
writeBackLegacyVisits();

function sameTarget(
  left: Pick<CheckoutScope, "environmentId" | "coreId">,
  right: Pick<CheckoutScope, "environmentId" | "coreId">,
) {
  return left.environmentId === right.environmentId && left.coreId === right.coreId;
}

export function rememberWorktreeVisit(
  scope: CheckoutScope,
  tabId: string | undefined,
  path: string | undefined,
) {
  const current = worktreeVisitStore.getState();
  const { coreId, environmentId, spaceId } = scope;
  const space = { coreId, environmentId, spaceId, tabId };
  const checkout = { coreId, environmentId, path };
  const next = {
    spaces: tabId
      ? [
          { ...space, tabId },
          ...current.spaces.filter(
            (entry) => !(sameTarget(entry, scope) && entry.spaceId === spaceId),
          ),
        ].slice(0, MAX_VISITS)
      : current.spaces,
    checkouts: path
      ? [
          { ...checkout, path },
          ...current.checkouts.filter(
            (entry) => !(sameTarget(entry, scope) && entry.path === path),
          ),
        ].slice(0, MAX_VISITS)
      : current.checkouts,
  };
  try {
    worktreeVisitStore.setState(next);
  } catch {
    // Keep the previous visit order when storage rejects the update.
  }
}

export function rememberedWorktreeTab(scope: CheckoutScope) {
  return worktreeVisitStore
    .getState()
    .spaces.find((entry) => sameTarget(entry, scope) && entry.spaceId === scope.spaceId)?.tabId;
}

export function checkoutVisitOrder({ client, coreId }: CompactWorktreeSpace) {
  const scope = { coreId, environmentId: client.target.environmentId };
  const { checkouts } = worktreeVisitStore.getState();
  return new Map(
    checkouts.flatMap((entry, index) =>
      sameTarget(entry, scope) ? [[entry.path, checkouts.length - index]] : [],
    ),
  );
}
