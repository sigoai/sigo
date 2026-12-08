import type { LayoutView } from "@sigo/layout/client";
import {
  applyMovePane,
  type LayoutNode,
  type LayoutSnapshot,
  type MovePaneIntent,
} from "@sigo/layout/contract";
import { replaceEqualDeep, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { useSyncExternalStore } from "react";

/** Reason a locally predicted `move-pane` layout was reverted to the authoritative snapshot. */
export type MovePaneRollbackReason = "obsolete" | "unsupported" | "error";

/** Lifecycle hooks around a predicted `move-pane` edit (used to capture geometry for FLIP transitions). */
export interface MovePaneOptions {
  /** Invoked synchronously immediately before writing the predicted layout into the query cache. */
  onBeforePredict?: (predictedRoot: LayoutNode) => void;
  /** Invoked synchronously immediately before reverting a predicted layout back to the authoritative snapshot. */
  onBeforeRollback?: (reason: MovePaneRollbackReason, rollbackRoot: LayoutNode | undefined) => void;
}

/** Structured settlement outcome for a predicted `move-pane` edit (ADR-0020 Addendum). */
export type MovePaneOutcome =
  | { readonly kind: "settled"; readonly snapshot: LayoutSnapshot }
  | {
      readonly kind: "obsolete";
      readonly snapshot: LayoutSnapshot;
      readonly rolledBack: boolean;
    }
  | {
      readonly kind: "unsupported";
      /** True only on the first HTTP 400 rejection for this computer in the current session. */
      readonly firstNotice: boolean;
      readonly rolledBack: boolean;
      readonly error: unknown;
    }
  | {
      readonly kind: "error";
      readonly rolledBack: boolean;
      readonly error: unknown;
    };

/** Metadata tracked for an in-flight predicted `LayoutView` stored in TanStack Query cache. */
export interface ActiveMovePrediction {
  readonly view: LayoutView;
  readonly baseVersion: number;
  readonly spaceId: string;
  readonly tabId: string;
  readonly predictedRoot: LayoutNode;
  readonly onBeforeRollback:
    | ((reason: MovePaneRollbackReason, rollbackRoot: LayoutNode | undefined) => void)
    | undefined;
  settled: boolean;
}

/**
 * Tracks locally predicted `LayoutView` objects in TanStack Query cache (ADR-0020 Addendum).
 * Predicted views retain the base authoritative version:
 * - While in flight (`activePredictions`), stale fallback polls / duplicate watch snapshots at
 *   `version <= baseVersion` do not clobber the prediction, whereas newer authoritative updates
 *   (`version > baseVersion`) replace it and invoke `onBeforeRollback` if the layout differs.
 * - On explicit settlement or rollback, the active entry is cleared so authoritative receipts
 *   (even at the same version) replace the predicted view cleanly with zero client-side merging.
 */
const predictedViews = new WeakSet<LayoutView>();
const activePredictions = new WeakMap<LayoutView, ActiveMovePrediction>();

const unsupportedMovePaneComputers = new Set<string>();
const unsupportedMovePaneListeners = new Set<() => void>();

function emitUnsupportedMovePaneChange(): void {
  for (const listener of unsupportedMovePaneListeners) listener();
}

function subscribeUnsupportedMovePane(listener: () => void): () => void {
  unsupportedMovePaneListeners.add(listener);
  return () => {
    unsupportedMovePaneListeners.delete(listener);
  };
}

/**
 * Marks a computer (`environmentId`) as not supporting `move-pane` for the current session.
 * Returns `true` only the first time this computer is marked so callers show the upgrade notice once.
 */
export function markMovePaneUnsupported(environmentId: string): boolean {
  if (!environmentId || unsupportedMovePaneComputers.has(environmentId)) return false;
  unsupportedMovePaneComputers.add(environmentId);
  emitUnsupportedMovePaneChange();
  return true;
}

/** True when this computer has already rejected `move-pane` with HTTP 400 during the current session. */
export function isMovePaneUnsupported(environmentId: string | undefined): boolean {
  return Boolean(environmentId && unsupportedMovePaneComputers.has(environmentId));
}

/** Reactive session-scoped status: disables pane dragging and hides drag grips for unsupported computers. */
export function useMovePaneUnsupported(environmentId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribeUnsupportedMovePane,
    () => isMovePaneUnsupported(environmentId),
    () => false,
  );
}

/** Resets session-scoped unsupported-computer state between unit tests. */
export function resetMovePaneUnsupportedForTests(): void {
  if (unsupportedMovePaneComputers.size === 0) return;
  unsupportedMovePaneComputers.clear();
  emitUnsupportedMovePaneChange();
}

export function isUnsupportedMovePaneError(error: unknown): boolean {
  return error instanceof HTTPError && error.response.status === 400;
}

export function tabRootOf(
  snapshot: LayoutSnapshot | undefined,
  spaceId: string,
  tabId: string,
): LayoutNode | undefined {
  return snapshot?.value?.spaces
    .find((space) => space.id === spaceId)
    ?.tabs.find((tab) => tab.id === tabId)?.root;
}

export function predictMovePaneView(
  current: LayoutView | undefined,
  intent: MovePaneIntent,
): { readonly view: LayoutView; readonly root: LayoutNode } | undefined {
  const document = current?.value;
  if (!current || !document) return undefined;
  const spaceIndex = document.spaces.findIndex((space) => space.id === intent.spaceId);
  if (spaceIndex < 0) return undefined;
  const space = document.spaces[spaceIndex];
  if (!space) return undefined;
  const tabIndex = space.tabs.findIndex((tab) => tab.id === intent.tabId);
  if (tabIndex < 0) return undefined;
  const tab = space.tabs[tabIndex];
  if (!tab) return undefined;
  const moved = applyMovePane(tab.root, intent);
  if (moved.kind !== "updated") return undefined;
  const tabs = space.tabs.slice();
  tabs[tabIndex] = { ...tab, root: moved.root };
  const spaces = document.spaces.slice();
  spaces[spaceIndex] = { ...space, tabs };
  return {
    view: {
      ...current,
      value: { ...document, spaces },
    },
    root: moved.root,
  };
}

export function registerActivePrediction(
  prediction: Omit<ActiveMovePrediction, "settled">,
): ActiveMovePrediction {
  const record: ActiveMovePrediction = { ...prediction, settled: false };
  predictedViews.add(prediction.view);
  activePredictions.set(prediction.view, record);
  return record;
}

export function settleActivePrediction(prediction: ActiveMovePrediction | undefined): void {
  if (!prediction || prediction.settled) return;
  prediction.settled = true;
  activePredictions.delete(prediction.view);
}

function sameLayoutTree(a: LayoutNode | undefined, b: LayoutNode | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return replaceEqualDeep(a, b) === a;
}

/**
 * Merge two layout views: older versions never overwrite newer ones. A polling request may start first while push lands first,
 * so a stale response must not revert an already-updated sidebar/tab bar (ADR-0020 "no flash-back"). When a push snapshot omits
 * repository projections or pending places, keep the previous read's values.
 */
export function mergeLayoutView(current: LayoutView | undefined, next: LayoutView): LayoutView {
  if (!current) return next;
  if (current.version > next.version) return current;
  const merged = {
    ...next,
    // Full read (with repositories) is the complete projection for this round: normalize omitted pendingRepositories to empty,
    // otherwise stale pending entries would never clear after "pending first, recovered later" (SIGO-198 review J6).
    ...(next.repositories
      ? { pendingRepositories: next.pendingRepositories ?? [] }
      : next.pendingRepositories
        ? {}
        : current.pendingRepositories && { pendingRepositories: current.pendingRepositories }),
    // Push snapshot carries layout only: keep repository projections from the previous read.
    ...(next.repositories ? {} : current.repositories && { repositories: current.repositories }),
    // Places and home update on full reads and pushes; keep previous values when write receipts omit them.
    ...(next.places ? {} : current.places && { places: current.places }),
    ...(next.home ? {} : current.home && { home: current.home }),
  };
  // Same as React Query's default structural sharing: keep the old object when content is unchanged,
  // so idle polling and duplicate receipts do not re-compute or re-render every layout consumer.
  const shared = replaceEqualDeep<LayoutView>(current, merged);
  // Authoritative writes must never remain tagged as predicted even if structurally equal to the prediction.
  if (shared === current && predictedViews.has(current)) {
    return { ...shared };
  }
  return shared;
}

/**
 * Merge an asynchronous poll or live watch snapshot into the layout cache:
 * - While a `move-pane` prediction is in flight, ignores stale snapshots at `next.version <= baseVersion`
 *   so 5s fallback polling does not clobber the predicted layout before the POST settles.
 * - When a newer authoritative snapshot (`next.version > baseVersion`) arrives while a prediction is
 *   in flight, invokes `onBeforeRollback("obsolete", incomingRoot)` right before applying the update
 *   if the tab tree differs from the predicted root, so FLIP animates smoothly instead of snapping.
 */
export function mergeIncomingLayoutView(
  current: LayoutView | undefined,
  next: LayoutView,
): LayoutView {
  if (current) {
    const active = activePredictions.get(current);
    if (active && !active.settled) {
      if (next.version <= active.baseVersion) return current;
      settleActivePrediction(active);
      const incomingRoot = tabRootOf(next, active.spaceId, active.tabId);
      if (!sameLayoutTree(incomingRoot, active.predictedRoot)) {
        active.onBeforeRollback?.("obsolete", incomingRoot);
      }
    }
  }
  return mergeLayoutView(current, next);
}

/** Per-mutation state tracking an optimistic `move-pane` prediction through retries and settlement. */
export interface MovePaneTracker {
  readonly intent: MovePaneIntent;
  readonly baseSnapshot: LayoutView | undefined;
  readonly onBeforeRollback: MovePaneOptions["onBeforeRollback"];
  predicted: LayoutView | undefined;
  prediction: ActiveMovePrediction | undefined;
  latestAuthoritative: LayoutSnapshot | undefined;
  rolledBack: boolean;
  firstUnsupportedNotice: boolean;
}

export function beginMovePanePrediction(
  client: QueryClient,
  queryKey: QueryKey,
  intent: MovePaneIntent,
  options: MovePaneOptions,
): MovePaneTracker {
  const baseSnapshot = client.getQueryData<LayoutView>(queryKey);
  const predicted = predictMovePaneView(baseSnapshot, intent);
  const tracker: MovePaneTracker = {
    intent,
    baseSnapshot,
    onBeforeRollback: options.onBeforeRollback,
    predicted: undefined,
    prediction: undefined,
    latestAuthoritative: undefined,
    rolledBack: false,
    firstUnsupportedNotice: false,
  };
  if (predicted && baseSnapshot) {
    options.onBeforePredict?.(predicted.root);
    const stored = client.setQueryData<LayoutView>(queryKey, predicted.view);
    if (stored) {
      tracker.predicted = stored;
      tracker.prediction = registerActivePrediction({
        view: stored,
        baseVersion: baseSnapshot.version,
        spaceId: intent.spaceId,
        tabId: intent.tabId,
        predictedRoot: predicted.root,
        onBeforeRollback: options.onBeforeRollback,
      });
    }
    void client.cancelQueries({ queryKey });
  }
  return tracker;
}

export function applyObsoleteMovePaneReceipt(
  client: QueryClient,
  queryKey: QueryKey,
  tracker: MovePaneTracker,
  snapshot: LayoutSnapshot,
  publish: (snapshot: LayoutSnapshot) => void,
): void {
  const current = client.getQueryData<LayoutView>(queryKey);
  const willRollback = Boolean(tracker.predicted && current === tracker.predicted);
  tracker.rolledBack = willRollback;
  if (willRollback) {
    const rollbackRoot = tabRootOf(snapshot, tracker.intent.spaceId, tracker.intent.tabId);
    tracker.onBeforeRollback?.("obsolete", rollbackRoot);
  }
  void client.cancelQueries({ queryKey });
  publish(snapshot);
}

export function rollbackMovePanePrediction(
  client: QueryClient,
  queryKey: QueryKey,
  tracker: MovePaneTracker,
  error: unknown,
  environmentId: string | undefined,
): void {
  const unsupported = isUnsupportedMovePaneError(error);
  if (unsupported && environmentId) {
    tracker.firstUnsupportedNotice = markMovePaneUnsupported(environmentId);
  }
  const rollbackTarget = tracker.latestAuthoritative ?? tracker.baseSnapshot;
  const current = client.getQueryData<LayoutView>(queryKey);
  const willRollback = Boolean(
    tracker.predicted && rollbackTarget && current === tracker.predicted,
  );
  tracker.rolledBack = willRollback;
  if (willRollback && rollbackTarget) {
    const rollbackRoot = tabRootOf(rollbackTarget, tracker.intent.spaceId, tracker.intent.tabId);
    tracker.onBeforeRollback?.(unsupported ? "unsupported" : "error", rollbackRoot);
    void client.cancelQueries({ queryKey });
    client.setQueryData<LayoutView>(queryKey, (existing) =>
      existing === tracker.predicted ? mergeLayoutView(existing, rollbackTarget) : existing,
    );
  }
}

export function classifyMovePaneError(
  error: unknown,
  tracker: MovePaneTracker | undefined,
): MovePaneOutcome {
  if (isUnsupportedMovePaneError(error)) {
    return {
      kind: "unsupported",
      firstNotice: tracker?.firstUnsupportedNotice ?? false,
      rolledBack: tracker?.rolledBack ?? false,
      error,
    };
  }
  return {
    kind: "error",
    rolledBack: tracker?.rolledBack ?? false,
    error,
  };
}
