import { repositoryProjectionSchema, type RepositoryProjection } from "@sigo/environment/contract";
import { z } from "zod";

import { versionedLayoutSchema, type VersionedLayout } from "../contract.ts";

/**
 * Layout read reply: layout snapshot plus per-Space repository projections computed by the environment (indexed by Space ID, ADR-0009).
 * Environments without repository projection (older Host daemon) omit it and Space rows show names only.
 * `repositories` and `places` are relaxed to unknown on the wire and validated per entry so old Host daemon shapes
 * without commonDir/checkout (SIGO-198) or a single bad path never fail the whole layout read.
 * `pendingRepositories` lists Spaces whose place could not be resolved this tick (Terminal exited and folder unavailable),
 * telling the sidebar to defer writing back order.
 */
const layoutViewSchema = versionedLayoutSchema.extend({
  repositories: z.record(z.string(), z.unknown()).optional(),
  places: z.record(z.string(), z.unknown()).optional(),
  home: z.string().max(4096).optional(),
  pendingRepositories: z.array(z.string()).optional(),
});

function parsePlaces(raw: Record<string, unknown> | undefined): Record<string, string> {
  const places: Record<string, string> = {};
  for (const [spaceId, value] of Object.entries(raw ?? {})) {
    const parsed = z.string().trim().min(1).max(4096).safeParse(value);
    if (parsed.success) places[spaceId] = parsed.data;
  }
  return places;
}

export interface LayoutView extends VersionedLayout {
  repositories?: Record<string, RepositoryProjection>;
  /** First Terminal place per Space, computed alongside repositories for naming unnamed Spaces. */
  places?: Record<string, string>;
  /** Host daemon user home directory, used solely to display home paths as `~`. */
  home?: string;
  pendingRepositories?: string[];
}

/**
 * Parse a layout read reply: the layout itself must be valid; each repository projection and place is validated
 * independently and invalid entries are dropped without breaking rename, close, or other layout edits.
 */
export function parseLayoutView(reply: unknown): LayoutView {
  const {
    repositories: raw,
    places: rawPlaces,
    home,
    pendingRepositories,
    ...snapshot
  } = layoutViewSchema.parse(reply);
  const repositories: Record<string, RepositoryProjection> = {};
  for (const [spaceId, value] of Object.entries(raw ?? {})) {
    const parsed = repositoryProjectionSchema.safeParse(value);
    if (parsed.success) repositories[spaceId] = parsed.data;
  }
  return {
    ...snapshot,
    ...(raw && { repositories }),
    ...(rawPlaces && { places: parsePlaces(rawPlaces) }),
    ...(home && { home }),
    ...(pendingRepositories && { pendingRepositories }),
  };
}

/** The current views included by a single layout subscription. */
export function parseLayoutViews(input: unknown): Record<string, LayoutView> {
  return Object.fromEntries(
    Object.entries(z.record(z.string(), z.unknown()).parse(input)).map(([coreId, view]) => [
      coreId,
      parseLayoutView(view),
    ]),
  );
}
