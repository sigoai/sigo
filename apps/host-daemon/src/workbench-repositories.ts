import type { RepositoryProjection } from "@sigo/environment/contract";
import { spacePlace, type LayoutSnapshot } from "@sigo/layout/contract";

import type { WorkbenchRepositories, WorkbenchTarget } from "./workbench-contract.ts";

/**
 * Per-Space repository projections and primary terminal places, indexed by Space ID; repo-less Spaces appear
 * only in `places`. Each Space picks the first terminal with a cwd as its place, or falls back to the Space's
 * `folder` (SIGO-198, matching Herdr App's `place`); Panes no longer vote, so linked-worktree Spaces group
 * separately from the main checkout. Display names use the same `places` (SIGO-195).
 * Spaces with no available place go into `pending`: the terminal may have exited or the directory may be
 * temporarily unreadable rather than outside Git, so the client avoids persisting this round's grouping to
 * shared order (SIGO-198 review J4).
 */
export async function projectSpaceRepositories(
  source: WorkbenchRepositories,
  target: WorkbenchTarget,
  document: LayoutSnapshot | null,
  signal?: AbortSignal,
): Promise<{
  repositories: Record<string, RepositoryProjection>;
  places: Record<string, string>;
  pending: string[];
}> {
  const terminals = source.cwds(target.coreId);
  const projector = source.projectorFor(target);
  // Compute each unique place once per round: remote targets go over SSH per place, so duplicate requests are wasteful (SIGO-195 review C7).
  const byPlace = new Map<string, ReturnType<typeof projector.project>>();
  const project = (place: string) => {
    let projection = byPlace.get(place);
    if (!projection) {
      projection = projector.project([place], signal);
      byPlace.set(place, projection);
    }
    return projection;
  };
  const entries = await Promise.all(
    (document?.spaces ?? []).map(async (space) => {
      const place = spacePlace(space, terminals);
      return [space.id, place, place ? await project(place) : undefined] as const;
    }),
  );
  const bySpace: Record<string, RepositoryProjection> = {};
  const places: Record<string, string> = {};
  const pending: string[] = [];
  for (const [spaceId, place, projection] of entries) {
    if (place) places[spaceId] = place;
    if (projection) bySpace[spaceId] = projection;
    else if (place === undefined) pending.push(spaceId);
  }
  return { repositories: bySpace, places, pending };
}
