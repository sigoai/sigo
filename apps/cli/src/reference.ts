import {
  parseReference,
  referenceControlCharacters,
  referenceKinds,
  referencePart,
  type ReferenceParts,
  type ResourceKind,
} from "./reference-grammar.ts";

interface NamedResource {
  readonly id: string;
  readonly name?: string | null;
}

interface ReferencePane extends NamedResource {
  readonly terminalAddress?: string;
}

interface ReferenceTab extends NamedResource {
  readonly panes: readonly ReferencePane[];
}

interface ReferenceSpace extends NamedResource {
  readonly checkoutDirectory?: string;
  readonly tabs: readonly ReferenceTab[];
}

interface ReferenceTarget extends NamedResource {
  readonly default?: boolean;
  /** Only populate for a local core discovered by the daemon. An unnamed target is the default core. */
  readonly socketPath?: string;
  readonly spaces: readonly ReferenceSpace[];
}

export interface ReferenceComputer extends NamedResource {
  readonly targets: readonly ReferenceTarget[];
}

export interface ReferenceContext {
  /** Compare inherited pane hints against the local daemon's existing catalog. */
  readonly pane?: { readonly socketPath: string; readonly terminalAddress: string };
  /** Absolute root of the current Git checkout, including the worktree when applicable. */
  readonly checkoutDirectory?: string;
}

export interface ReferenceLocation {
  readonly computerId: string;
  readonly targetId?: string;
  readonly spaceId?: string;
  readonly tabId?: string;
  readonly paneId?: string;
  readonly terminalAddress?: string;
}

export interface ReferenceCandidate {
  readonly selector: string;
  readonly label: string;
  readonly location: ReferenceLocation;
}

export type ReferenceResolution =
  | { readonly kind: "resolved"; readonly location: ReferenceLocation }
  | { readonly kind: "invalid" }
  | { readonly kind: "missing"; readonly candidates: readonly ReferenceCandidate[] }
  | { readonly kind: "ambiguous"; readonly candidates: readonly ReferenceCandidate[] }
  | { readonly kind: "unmatched"; readonly resource: ResourceKind; readonly value: string };

interface ResourcePath {
  readonly computer: ReferenceComputer;
  readonly target?: ReferenceTarget;
  readonly space?: ReferenceSpace;
  readonly tab?: ReferenceTab;
  readonly pane?: ReferencePane;
}

function expand(paths: readonly ResourcePath[], level: ResourceKind): ResourcePath[] {
  return paths.flatMap((path) => {
    switch (level) {
      case "computer":
        return [path];
      case "target":
        return path.computer.targets.map((target) => ({ ...path, target }));
      case "space":
        return path.target?.spaces.map((space) => ({ ...path, space })) ?? [];
      case "tab":
        return path.space?.tabs.map((tab) => ({ ...path, tab })) ?? [];
      case "pane":
        return path.tab?.panes.map((pane) => ({ ...path, pane })) ?? [];
    }
  });
}

function pathsThrough(catalog: readonly ReferenceComputer[], kind: ResourceKind): ResourcePath[] {
  let paths: ResourcePath[] = catalog.map((computer) => ({ computer }));
  for (const level of referenceKinds) {
    paths = expand(paths, level);
    if (level === kind) break;
  }
  return paths;
}

function locationOf({ computer, target, space, tab, pane }: ResourcePath): ReferenceLocation {
  return {
    computerId: computer.id,
    ...(target && { targetId: target.id }),
    ...(space && { spaceId: space.id }),
    ...(tab && { tabId: tab.id }),
    ...(pane && { paneId: pane.id }),
    ...(pane?.terminalAddress && { terminalAddress: pane.terminalAddress }),
  };
}

export function referenceSelector({
  computerId,
  targetId,
  spaceId,
  tabId,
  paneId,
}: ReferenceLocation): string {
  const computerPart = referencePart(computerId, /[%:/]/gu);
  const targetPart = targetId ? `:${referencePart(targetId, /[%:/]/gu)}` : "";
  const spacePart = spaceId ? `/${referencePart(spaceId, /[%/]/gu)}` : "";
  const tabPart = tabId ? `/${referencePart(tabId, paneId ? /[%/.]/gu : /[%/]/gu)}` : "";
  const panePart = paneId ? `.${referencePart(paneId, /[%/.]/gu)}` : "";
  return computerPart + targetPart + spacePart + tabPart + panePart;
}

function candidatesOf(matches: readonly ResourcePath[]): ReferenceCandidate[] {
  return matches
    .map((path) => ({
      selector: referenceSelector(locationOf(path)),
      label: referenceKinds
        .flatMap((kind) => {
          const entry = path[kind];
          return entry?.name ? [entry.name.replaceAll(referenceControlCharacters, " ")] : [];
        })
        .join(" / "),
      location: locationOf(path),
    }))
    .sort((left, right) =>
      left.selector < right.selector ? -1 : Number(left.selector > right.selector),
    );
}

function matchRank(path: ResourcePath, kind: ResourceKind, value: string): number {
  const item = path[kind];
  if (!item) return 0;
  if (item.id === value) return 3;
  const lower = value.toLowerCase();
  const name = item.name?.toLowerCase();
  const address = kind === "pane" ? path.pane?.terminalAddress?.toLowerCase() : undefined;
  if (name === lower || address === lower) return 2;
  return item.id.toLowerCase().startsWith(lower) ||
    name?.startsWith(lower) ||
    address?.startsWith(lower)
    ? 1
    : 0;
}

function bestMatches(matches: readonly ResourcePath[], kind: ResourceKind, value: string) {
  const ranked = matches.map((path) => ({ path, rank: matchRank(path, kind, value) }));
  const rank = ranked.reduce((best, item) => Math.max(best, item.rank), 0);
  return rank ? ranked.filter((item) => item.rank === rank).map((item) => item.path) : [];
}

function samePathThrough(left: ResourcePath, right: ResourcePath, kind: ResourceKind): boolean {
  for (const level of referenceKinds) {
    if (!right[level] || left[level] !== right[level]) return false;
    if (level === kind) return true;
  }
  return false;
}

function contextPaths(
  catalog: readonly ReferenceComputer[],
  context: ReferenceContext | undefined,
) {
  const pane = context?.pane;
  const checkout = context?.checkoutDirectory;
  return {
    pane: pane
      ? pathsThrough(catalog, "pane").filter(
          ({ target, pane: item }) =>
            target?.socketPath === pane.socketPath &&
            item?.terminalAddress === pane.terminalAddress,
        )
      : [],
    checkout: checkout
      ? pathsThrough(catalog, "space").filter(
          ({ target, space }) => target?.socketPath && space?.checkoutDirectory === checkout,
        )
      : [],
  };
}

function infer(
  matches: readonly ResourcePath[],
  kind: ResourceKind,
  context: ReturnType<typeof contextPaths>,
): ResourcePath[] {
  const inPane = matches.filter((path) =>
    context.pane.some((source) => samePathThrough(path, source, kind)),
  );
  if (inPane.length) return inPane;
  return matches.filter((path) =>
    context.checkout.some((source) => samePathThrough(path, source, kind)),
  );
}

function resolveParts(
  matches: ResourcePath[],
  kind: ResourceKind,
  parts: ReferenceParts,
  context: ReturnType<typeof contextPaths>,
): ReferenceResolution {
  for (const level of referenceKinds) {
    matches = expand(matches, level);
    const value = parts[level];
    if (value !== undefined) {
      matches = bestMatches(matches, level, value);
      if (!matches.length) return { kind: "unmatched", resource: level, value };
      if (matches.length > 1) return { kind: "ambiguous", candidates: candidatesOf(matches) };
    } else {
      const inferred = infer(matches, level, context);
      if (inferred.length) matches = inferred;
      else if (level === "target" && parts.computer && level !== kind) {
        const defaults = matches.filter(({ target }) => target?.default);
        matches = defaults.length ? defaults : matches.filter(({ target }) => !target?.name);
      }
      if (level === kind && inferred.length !== 1) {
        return { kind: "missing", candidates: candidatesOf(matches) };
      }
    }
    if (level === kind) break;
  }
  const first = matches[0];
  return first
    ? { kind: "resolved", location: locationOf(first) }
    : { kind: "missing", candidates: [] };
}

export function resolveReference({
  catalog,
  kind,
  selector,
  context,
}: {
  readonly catalog: readonly ReferenceComputer[];
  readonly kind: ResourceKind;
  readonly selector?: string;
  readonly context?: ReferenceContext;
}): ReferenceResolution {
  const parts = parseReference(selector ?? "", kind);
  if (!parts) return { kind: "invalid" };
  return resolveParts(
    catalog.map((computer) => ({ computer })),
    kind,
    parts,
    contextPaths(catalog, context),
  );
}
