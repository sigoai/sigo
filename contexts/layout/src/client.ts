import {
  repositoryProjectionSchema,
  type RepositoryProjection,
  type RepositoryWorktree,
} from "@sigo/environment/contract";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  versionedLayoutSchema,
  spaceDisplayName,
  type LayoutSpace,
  type VersionedLayout,
} from "./contract.ts";

// Shared client layout projection: tolerant reply parsing, sidebar Space grouping by computer and checkout,
// and `hc machine` status copy. Web and mobile share these rules to avoid order drift from Herdr App (SIGO-201).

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

/**
 * Display name for a Space in the layout view. Checkout path takes precedence over first Terminal place since worktree
 * directory names come from the checkout root while the Terminal may be in a subdirectory. Falls back to folder on older Host daemon.
 */
export function spaceName(
  space: LayoutSpace,
  index: number,
  view: Pick<LayoutView, "repositories" | "places" | "home">,
): string {
  const repository = view.repositories?.[space.id];
  return spaceDisplayName(space, index, {
    checkoutPath: repository?.checkout.path,
    place: view.places?.[space.id],
    home: view.home,
  });
}

/** Sidebar presentation of an `hc machine` target: machine name, connection state, and disconnect timestamp (SIGO-200 / SIGO-259). */
export interface SpaceMachine {
  name: string;
  state: string;
  rawState?: string | null | undefined;
  since: number | null;
  why: string | null;
  expectedId?: string | undefined;
  actualId?: string | undefined;
}

export interface ComputerSpace {
  coreId: string;
  spaceId: string;
  /** Space name; auto-derived from first Terminal checkout/directory when unnamed, falling back to "Space N". */
  name: string;
  /** Core display name attached when another core has a Space with the same name, otherwise undefined. */
  core: string | undefined;
  /** `hc machine` target hosting this Space; undefined on a local core. */
  machine?: SpaceMachine | undefined;
  /** Summary of the Space's repository and checkout; undefined when environment could not resolve a repo (name-only row). */
  repository?: SpaceRepository | undefined;
  /** Space launch folder; used by the worktree entry to identify its checkout if repository projection is unavailable (SIGO-199 review K4). */
  folder?: string | undefined;
  /**
   * Parent checkout inferred from place/folder when git cannot answer (worktree directory deleted, repository projection empty),
   * allowing `<repo>/.worktrees/<name>` or `<repo>.worktrees/<name>` to still group under an existing main checkout Space.
   * Used only for grouping, never to fabricate a branch (SIGO-195).
   */
  worktreeParent?: string | undefined;
  /** Linked worktree Space: rendered indented under the repository's first main checkout Space (SIGO-198). */
  nested: boolean;
}

export interface SpaceRepository {
  /** Repository identity: git common dir; matches only within the same target (core). */
  commonDir: string;
  /** Root directory of the Space's actual checkout (used by worktree entry to match existing Spaces, SIGO-199). */
  path: string;
  /** Branch of the Space's checkout, short SHA on detached HEAD, or `""` when none. */
  branch: string;
  /** Commits behind upstream for this checkout, set only when > 0. */
  behind: number | undefined;
  /** True when the checkout is a linked worktree (repo has a separate main checkout). */
  linked: boolean;
  /** All worktrees from `git worktree list`, with the main worktree first. */
  worktrees: RepositoryWorktree[];
}

/** Repository summary for a Space row: uses the Space's actual checkout branch and behind count (SIGO-198), not the main worktree's. */
export function spaceRepository(
  projection: RepositoryProjection | undefined,
): SpaceRepository | undefined {
  if (!projection) return undefined;
  const { checkout } = projection;
  return {
    commonDir: projection.commonDir,
    path: checkout.path,
    branch: checkout.branch ?? checkout.head ?? "",
    behind: checkout.behind && checkout.behind > 0 ? checkout.behind : undefined,
    linked: checkout.linked,
    worktrees: projection.worktrees,
  };
}

/** Repository identity scoped by target core: identical paths on different cores or machines remain distinct. */
function repositoryKey(space: ComputerSpace): string | undefined {
  return space.repository ? `${space.coreId}\u0000repo:${space.repository.commonDir}` : undefined;
}

function trimPath(path: string): string {
  return path.trim().replace(/[\\/]+$/, "");
}

function pathKey(space: ComputerSpace, path: string): string {
  return `${space.coreId}\u0000path:${trimPath(path)}`;
}

/**
 * Infer parent checkout from path conventions when git cannot answer (deleted, prunable worktree directory):
 * `repo/.worktrees/name` and `repo.worktrees/name` are standard Sigo/Herdr layouts.
 * Returns only the parent checkout path; `groupSpaces` verifies whether a matching main Space exists.
 */
function inferWorktreeParent(...paths: (string | undefined)[]): string | undefined {
  for (const raw of paths) {
    const path = raw?.trim();
    if (!path) continue;
    const nested = /^(.*)[\\/]\.worktrees[\\/].+/.exec(path);
    if (nested?.[1]) return trimPath(nested[1]);
    const sibling = /^(.*[\\/])?([^\\/]+)\.worktrees[\\/].+/.exec(path);
    if (sibling?.[2]) {
      const parent = `${sibling[1] ?? ""}${sibling[2]}`;
      const trimmed = trimPath(parent);
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

/**
 * Group Spaces by checkout (SIGO-198, rules from Herdr App `ordered()`): place non-linked Spaces in existing order,
 * with each repository's linked worktree Spaces grouped directly after its first main checkout Space (moved from their
 * original slots). Repositories without a main checkout Space leave linked Spaces unindented at top level, preserving
 * relative order so write-backs converge.
 *
 * When repository projection is empty and the path is under `.worktrees`, fall back to grouping by parent path under an
 * existing main Space for deleted worktrees without fabricating branch data (SIGO-195); unmatched rows stay top-level.
 */
export function groupSpaces(rows: readonly ComputerSpace[]): ComputerSpace[] {
  const entries = rows.map((row) => {
    const own = row.repository?.path ?? row.folder;
    const ownKey = own && trimPath(own) ? pathKey(row, own) : undefined;
    return {
      row,
      repo: repositoryKey(row),
      parentKey: row.worktreeParent ? pathKey(row, row.worktreeParent) : undefined,
      ownKey,
    };
  });
  // Path aliases for main Spaces: use repo identity when present, otherwise own path; linked/fallback children cannot be parents.
  const aliases = new Map<string, string>();
  for (const { row, repo, parentKey, ownKey } of entries) {
    if (parentKey) continue;
    if (repo) {
      if (!row.repository?.linked && row.repository?.path)
        aliases.set(pathKey(row, row.repository.path), repo);
    } else if (ownKey) {
      aliases.set(ownKey, ownKey);
    }
  }
  const grouped = entries.map((entry) => {
    const group = entry.repo ?? (entry.parentKey ? aliases.get(entry.parentKey) : entry.ownKey);
    const child = entry.repo
      ? Boolean(entry.row.repository?.linked)
      : Boolean(entry.parentKey && group);
    return {
      row: entry.row,
      repo: entry.repo,
      parentKey: entry.parentKey,
      ownKey: entry.ownKey,
      group,
      child,
    };
  });
  const mains = new Set(grouped.flatMap(({ group, child }) => (group && !child ? [group] : [])));
  const nested = ({ group, child }: { group: string | undefined; child: boolean }): boolean =>
    Boolean(child && group && mains.has(group));
  const placed = new Set<string>();
  const out: ComputerSpace[] = [];
  for (const entry of grouped) {
    if (nested(entry)) continue;
    out.push({ ...entry.row, nested: false });
    const { group, child } = entry;
    if (!group || child || placed.has(group)) continue;
    placed.add(group);
    for (const kid of grouped.filter((candidate) => nested(candidate) && candidate.group === group))
      out.push({ ...kid.row, nested: true });
  }
  return out;
}

type Core = TerminalDirectory["cores"][number];

/** Flatten core layouts into grouped Space rows: ordered by core order in directory, then grouped order within each core. */
export function computerSpaces(
  cores: readonly Core[],
  layouts: readonly (LayoutView | undefined)[],
): ComputerSpace[] {
  // Same core may be discovered via two socket paths: deduplicate by coreId keeping first occurrence to prevent duplicate
  // Space rows and React keys and keep written-back ID lists consistent with the document (SIGO-198 review J3).
  const seen = new Set<string>();
  const unique = cores.flatMap((core, index) => {
    if (seen.has(core.coreId)) return [];
    seen.add(core.coreId);
    return [{ core, index }];
  });
  const rows = unique.flatMap(({ core, index: coreIndex }) => {
    const view = layouts[coreIndex];
    return groupSpaces(
      (view?.value?.spaces ?? [])
        .filter((space) => space["botHidden"] !== true)
        .map((space, index) => {
          const repository = spaceRepository(view?.repositories?.[space.id]);
          const folder =
            typeof space.folder === "string" && space.folder.trim() ? space.folder : undefined;
          // Group strictly by the first Terminal's current place: `folder` is only the creation directory and must not
          // masquerade as the current location if the Terminal moved away. Fall back to `folder` only for older Host daemon without `places`.
          const place = view?.places?.[space.id];
          const worktreeParent = repository ? undefined : inferWorktreeParent(place || folder);
          const row: ComputerSpace = {
            coreId: core.coreId,
            spaceId: space.id,
            name: spaceName(space, index, view ?? {}),
            core: undefined,
            machine: core.machine
              ? {
                  name: core.machine.name,
                  state: core.machine.state,
                  ...(core.machine.rawState !== undefined && { rawState: core.machine.rawState }),
                  since: core.machine.since,
                  why: core.machine.why,
                  ...(core.machine.expectedId !== undefined && {
                    expectedId: core.machine.expectedId,
                  }),
                  ...(core.machine.actualId !== undefined && { actualId: core.machine.actualId }),
                }
              : undefined,
            repository,
            folder,
            nested: false,
          };
          if (worktreeParent) row.worktreeParent = worktreeParent;
          return row;
        }),
    );
  });
  const coreNames = new Map(
    unique.map(({ core, index }) => [core.coreId, core.name || `core ${index + 1}`]),
  );
  const coresByName = new Map<string, Set<string>>();
  for (const { name, coreId } of rows)
    coresByName.set(name, (coresByName.get(name) ?? new Set()).add(coreId));
  return rows.map(({ coreId, spaceId, name, machine, repository, folder, nested }) => ({
    coreId,
    spaceId,
    name,
    // Machine rows already show the machine name, so omit the duplicate core name (SIGO-200 review L12).
    core: !machine && (coresByName.get(name)?.size ?? 0) > 1 ? coreNames.get(coreId) : undefined,
    machine,
    repository,
    folder,
    nested,
  }));
}

/** Expected Space order per core document; keeps first occurrence on duplicates to match the document ID set. */
export function spaceOrder(rows: readonly ComputerSpace[]): Map<string, string[]> {
  const order = new Map<string, string[]>();
  for (const row of rows) {
    const ids = order.get(row.coreId);
    if (!ids) {
      order.set(row.coreId, [row.spaceId]);
      continue;
    }
    if (!ids.includes(row.spaceId)) ids.push(row.spaceId);
  }
  return order;
}

/** Connection status label for an `hc machine` target; directory and layout refresh automatically on reconnect. */
export function machineStatusText(
  machine: Pick<SpaceMachine, "state" | "rawState" | "since">,
  now: number = Date.now(),
): string {
  if (machine.state === "identity_mismatch") return "Identity changed";
  if (machine.rawState === "needs_login" || machine.state === "needs_login") return "Sign in again";
  switch (machine.state) {
    case "connected":
      return "Online";
    case "connecting":
    case "reconnecting":
      return "Reconnecting…";
    default: {
      if (!machine.since) return "Disconnected";
      const minutes = Math.max(1, Math.floor((now - machine.since) / 60_000));
      return `Disconnected ${minutes} min`;
    }
  }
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
