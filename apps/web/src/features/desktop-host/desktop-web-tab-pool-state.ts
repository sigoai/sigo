import type { DesktopBridgeNavigateEvent } from "@sigo/desktop-bridge";
import type { WorkspaceBrowserResource } from "@sigo/workspaces/contract";

import {
  WORKSPACE_SETTINGS_PAGES,
  type WorkspaceSettingsPage,
} from "../workspaces/workspaces-links.ts";

/** Maximum mounted Web surface tabs retained simultaneously in the DOM (ADR-0087 §5). */
export const MAX_MOUNTED_WEB_TABS = 8;

export interface MountedWebTab {
  readonly requestId?: string | undefined;
  readonly tabId: string;
  readonly route: string;
  readonly peek: boolean;
  readonly lastUsedSeq: number;
}

export interface WebTabPoolState {
  readonly tabs: readonly MountedWebTab[];
  readonly activeTabId: string | undefined;
  readonly nextSeq: number;
  readonly latestNativeRequest?: bigint | undefined;
}

export function createInitialWebTabPool(initialRoute: string): WebTabPoolState {
  return {
    tabs: [
      {
        tabId: "primary",
        route: initialRoute || "/",
        peek: false,
        lastUsedSeq: 1,
      },
    ],
    activeTabId: "primary",
    nextSeq: 2,
  };
}

/**
 * Pure state transition for `NavigateWebSurface`:
 * - Updates an existing `tabId` in place (preserving its mounted React key/DOM subtree), OR
 * - Appends a new mounted tab, evicting the least-recently-used inactive tab when exceeding `maxTabs`.
 */
export function navigateWebTabPool(
  state: WebTabPoolState,
  event: DesktopBridgeNavigateEvent,
  maxTabs: number = MAX_MOUNTED_WEB_TABS,
): WebTabPoolState {
  const request =
    event.requestId && /^\d+$/.test(event.requestId) ? BigInt(event.requestId) : undefined;
  if (
    request !== undefined &&
    state.latestNativeRequest !== undefined &&
    request < state.latestNativeRequest
  ) {
    return state;
  }
  const latestNativeRequest = request ?? state.latestNativeRequest;
  const tabId = event.tabId.trim() || "primary";
  const route = event.route.trim() || "/";
  const seq = state.nextSeq;
  const existingIndex = state.tabs.findIndex((tab) => tab.tabId === tabId);

  if (existingIndex !== -1) {
    const updated = state.tabs.map((tab, idx) =>
      idx === existingIndex
        ? { ...tab, route, peek: event.peek, lastUsedSeq: seq, requestId: event.requestId }
        : tab,
    );
    return {
      latestNativeRequest,
      tabs: updated,
      activeTabId: event.activate ? tabId : state.activeTabId,
      nextSeq: seq + 1,
    };
  }

  let baseTabs = [...state.tabs];
  // Replace the implicit initial placeholder tab once native opens its first explicit tab.
  if (
    baseTabs.length === 1 &&
    baseTabs[0]?.tabId === "primary" &&
    tabId !== "primary" &&
    baseTabs[0].route === "/"
  ) {
    baseTabs = [];
  }

  while (!event.peek && baseTabs.filter((tab) => !tab.peek).length >= maxTabs) {
    let evictIdx = -1;
    let lowestSeq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < baseTabs.length; i += 1) {
      const candidate = baseTabs[i];
      if (!candidate || candidate.peek) continue;
      if (candidate.tabId === state.activeTabId && !event.activate) continue;
      if (candidate.lastUsedSeq < lowestSeq) {
        lowestSeq = candidate.lastUsedSeq;
        evictIdx = i;
      }
    }
    if (evictIdx === -1) evictIdx = 0;
    baseTabs.splice(evictIdx, 1);
  }

  baseTabs.push({
    tabId,
    route,
    peek: event.peek,
    lastUsedSeq: seq,
    requestId: event.requestId,
  });

  return {
    latestNativeRequest,
    tabs: baseTabs,
    activeTabId: event.activate ? tabId : (state.activeTabId ?? tabId),
    nextSeq: seq + 1,
  };
}

/** Evicts `tabId` from the mounted Web tab pool and activates the most recent remaining tab. */
export function closeWebTabPool(state: WebTabPoolState, tabId: string): WebTabPoolState {
  const remaining = state.tabs.filter((tab) => tab.tabId !== tabId);
  if (remaining.length === state.tabs.length) return state;

  let nextActive = state.activeTabId;
  if (nextActive === tabId) {
    let best: MountedWebTab | undefined;
    for (const tab of remaining) {
      if (!best || tab.lastUsedSeq > best.lastUsedSeq) best = tab;
    }
    nextActive = best?.tabId;
  }

  return {
    ...state,
    tabs: remaining,
    activeTabId: nextActive,
  };
}

export type ParsedDesktopWebRoute =
  | { readonly kind: "bot"; readonly botId: string; readonly environmentId: string | undefined }
  | {
      readonly kind: "explainers";
      readonly requested: string;
      readonly followUpId: string | undefined;
    }
  | {
      readonly kind: "workspaces";
      readonly requested: string;
      readonly settings: WorkspaceSettingsPage | undefined;
      readonly resource: WorkspaceBrowserResource | undefined;
      readonly tab: "projects" | "documents" | "explainers" | undefined;
      readonly sharedExplainer: string | undefined;
      readonly taskLabel: string | undefined;
      readonly taskStatus: string | undefined;
    }
  | { readonly kind: "home" };

const WORKSPACE_TABS = new Set(["projects", "documents", "explainers"]);
const WORKSPACE_SETTINGS = new Set<string>(WORKSPACE_SETTINGS_PAGES);

/** Parses a relative Web surface route string into a strongly typed view target. */
export function parseDesktopWebRoute(rawRoute: string): ParsedDesktopWebRoute {
  let params: URLSearchParams;
  try {
    const parsed = new URL(rawRoute || "/", "https://desktop.local");
    params = parsed.searchParams;
  } catch {
    return { kind: "home" };
  }

  // Settings pages are native under `host: "desktop"` (ADR-0087); `?settings=` never renders Web Settings.
  const environmentId = params.get("env") ?? params.get("environment") ?? undefined;

  const botId = params.get("bot");
  if (botId) {
    return { kind: "bot", botId, environmentId };
  }

  const explainers = params.get("explainers");
  if (explainers) {
    return {
      kind: "explainers",
      requested: explainers,
      followUpId: params.get("followUp") ?? undefined,
    };
  }

  const workspaces = params.get("workspaces");
  if (workspaces) {
    const rawTab = params.get("tab");
    const tab =
      rawTab && WORKSPACE_TABS.has(rawTab)
        ? (rawTab as "projects" | "documents" | "explainers")
        : undefined;
    const rawWsSettings = params.get("workspaceSettings");
    const workspaceSettings =
      rawWsSettings && WORKSPACE_SETTINGS.has(rawWsSettings)
        ? (rawWsSettings as WorkspaceSettingsPage)
        : undefined;
    const taskId = params.get("task");
    const documentId = params.get("document");
    const projectId = params.get("project");
    let resource: WorkspaceBrowserResource | undefined;
    if (taskId) resource = { kind: "task", id: taskId };
    else if (documentId) resource = { kind: "document", id: documentId };
    else if (projectId) resource = { kind: "project", id: projectId };

    return {
      kind: "workspaces",
      requested: workspaces,
      settings: workspaceSettings,
      resource,
      tab,
      sharedExplainer: params.get("sharedExplainer") ?? undefined,
      taskLabel: params.get("taskLabel") ?? undefined,
      taskStatus: params.get("taskStatus") ?? undefined,
    };
  }

  return { kind: "home" };
}
