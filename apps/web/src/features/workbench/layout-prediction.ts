import type { LayoutView } from "@sigo/layout/client";
import {
  applyMovePane,
  type LayoutNode,
  type VersionedLayout,
  type MovePaneIntent,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { replaceEqualDeep, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { HTTPError } from "ky";

import { useWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

/** Reason a locally predicted `move-pane` layout was reverted to the authoritative snapshot. */
export type MovePaneRollbackReason = "obsolete" | "unsupported" | "error";

/** Lifecycle hooks around a predicted `move-pane` edit (used to capture geometry for FLIP transitions). */
export interface MovePaneOptions {
  /** Invoked synchronously immediately before writing the predicted layout into the Workbench. */
  onBeforePredict?: (predictedRoot: LayoutNode) => void;
  /** Invoked synchronously immediately before reverting a predicted layout back to the authoritative snapshot. */
  onBeforeRollback?: (reason: MovePaneRollbackReason, rollbackRoot: LayoutNode | undefined) => void;
}

/** Structured settlement outcome for a predicted `move-pane` edit (ADR-0020 Addendum). */
export type MovePaneOutcome =
  | { readonly kind: "settled"; readonly snapshot: VersionedLayout }
  | {
      readonly kind: "obsolete";
      readonly snapshot: VersionedLayout;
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

/** Reactive session-scoped status for computers that rejected pane moves. */
export function useMovePaneUnsupported(environmentId: string | undefined): boolean {
  return useStore(
    useWorkbenchStores().layoutInteractionStore,
    ({ unsupportedMovePaneComputers }) =>
      environmentId !== undefined && unsupportedMovePaneComputers.has(environmentId),
  );
}

function markUnsupported(stores: WorkbenchStores, environmentId: string): boolean {
  const { layoutInteractionStore } = stores;
  const existing = layoutInteractionStore.getState().unsupportedMovePaneComputers;
  if (existing.has(environmentId)) return false;
  layoutInteractionStore.setState({
    unsupportedMovePaneComputers: new Set([...existing, environmentId]),
  });
  return true;
}

export function isUnsupportedMovePaneError(error: unknown): boolean {
  return error instanceof HTTPError && error.response.status === 400;
}

export function tabRootOf(
  snapshot: VersionedLayout | undefined,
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
  return replaceEqualDeep<LayoutView>(current, merged);
}

export interface MovePaneTracker {
  readonly intent: MovePaneIntent;
  readonly onBeforeRollback: MovePaneOptions["onBeforeRollback"];
  readonly prediction: LayoutView | undefined;
  readonly epoch: object;
  unsubscribe?: (() => void) | undefined;
  latestAuthoritative?: VersionedLayout | undefined;
  rolledBack: boolean;
  firstUnsupportedNotice: boolean;
}

function publishPrediction(stores: WorkbenchStores, key: string, tracker: MovePaneTracker) {
  const { layoutInteractionStore } = stores;
  layoutInteractionStore.setState(({ movePredictions }) => ({
    movePredictions: new Map(movePredictions).set(key, tracker),
  }));
}

export function clearMovePrediction(
  stores: WorkbenchStores,
  key: string,
  tracker: MovePaneTracker,
) {
  tracker.unsubscribe?.();
  tracker.unsubscribe = undefined;
  const { layoutInteractionStore } = stores;
  const current = layoutInteractionStore.getState().movePredictions;
  if (current.get(key) !== tracker) return;
  const movePredictions = new Map(current);
  movePredictions.delete(key);
  layoutInteractionStore.setState({ movePredictions });
}

export function beginMovePanePrediction(
  stores: WorkbenchStores,
  client: QueryClient,
  queryKey: QueryKey,
  key: string,
  intent: MovePaneIntent,
  options: MovePaneOptions,
): MovePaneTracker {
  const base = client.getQueryData<LayoutView>(queryKey);
  const predicted = predictMovePaneView(base, intent);
  const tracker: MovePaneTracker = {
    intent,
    onBeforeRollback: options.onBeforeRollback,
    prediction: predicted?.view,
    epoch: stores.attachments.epoch,
    rolledBack: false,
    firstUnsupportedNotice: false,
  };
  if (!predicted || !base) return tracker;
  const previous = stores.layoutInteractionStore.getState().movePredictions.get(key);
  if (previous) clearMovePrediction(stores, key, previous);
  options.onBeforePredict?.(predicted.root);
  publishPrediction(stores, key, tracker);
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey, exact: true });
  tracker.unsubscribe = cache.subscribe((event) => {
    if (event.type !== "updated" || event.query !== query) return;
    const authoritative = client.getQueryData<LayoutView>(queryKey);
    if (!authoritative || authoritative.version <= base.version) return;
    const root = tabRootOf(authoritative, intent.spaceId, intent.tabId);
    if (replaceEqualDeep(predicted.root, root) !== predicted.root) {
      tracker.onBeforeRollback?.("obsolete", root);
    }
    clearMovePrediction(stores, key, tracker);
  });
  return tracker;
}

export function reportMoveRollback(
  stores: WorkbenchStores,
  key: string,
  tracker: MovePaneTracker,
  reason: MovePaneRollbackReason,
  snapshot: VersionedLayout | undefined,
) {
  if (stores.layoutInteractionStore.getState().movePredictions.get(key) !== tracker) return;
  tracker.rolledBack = true;
  tracker.onBeforeRollback?.(
    reason,
    tabRootOf(snapshot, tracker.intent.spaceId, tracker.intent.tabId),
  );
}

export function reportMoveError(
  stores: WorkbenchStores,
  key: string,
  tracker: MovePaneTracker,
  error: unknown,
  environmentId: string | undefined,
  authoritative: LayoutView | undefined,
) {
  const unsupported = isUnsupportedMovePaneError(error);
  if (unsupported && environmentId) {
    tracker.firstUnsupportedNotice = markUnsupported(stores, environmentId);
  }
  const latest = tracker.latestAuthoritative;
  reportMoveRollback(
    stores,
    key,
    tracker,
    unsupported ? "unsupported" : "error",
    latest && (!authoritative || latest.version >= authoritative.version) ? latest : authoritative,
  );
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
  return { kind: "error", rolledBack: tracker?.rolledBack ?? false, error };
}
