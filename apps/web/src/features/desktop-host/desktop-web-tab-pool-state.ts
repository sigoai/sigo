import type { DesktopBridgeNavigateEvent } from "@sigo/desktop-bridge";

import type { BotConnectorsRequest } from "../bots/bot-home-view.ts";
import { botSearchSchema } from "../bots/bot-links.ts";
import {
  linkedWorkspaceResource,
  workspaceBrowserSearchSchema,
  type WorkspaceSettingsPage,
  type LinkedWorkspaceResource,
} from "../workspaces/workspaces-links.ts";

/** Maximum mounted Web surface tabs retained simultaneously in the DOM (ADR-0087 §5). */
export const MAX_MOUNTED_WEB_TABS = 8;

export interface MountedWebTab {
  readonly requestId?: string | undefined;
  readonly tabId: string;
  readonly route: string;
  readonly peek: boolean;
  readonly lastUsedSeq: number;
  /** The app returned here by itself, so the page leads home instead of explaining that it is gone. */
  readonly restored?: boolean;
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

/** Ends the route of a page that Desktop returned to; matches `RESTORED` in `sigo-web-surface-client`. */
const RESTORED_SUFFIX = "&restored=1";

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
  const asked = event.route.trim() || "/";
  const restored = asked.endsWith(RESTORED_SUFFIX);
  const route = restored ? asked.slice(0, -RESTORED_SUFFIX.length) : asked;
  const seq = state.nextSeq;
  const existingIndex = state.tabs.findIndex((tab) => tab.tabId === tabId);

  if (existingIndex !== -1) {
    const updated = state.tabs.map((tab, idx) =>
      idx === existingIndex
        ? {
            tabId,
            route,
            peek: event.peek,
            lastUsedSeq: seq,
            requestId: event.requestId,
            ...(restored && { restored }),
          }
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
    ...(restored && { restored }),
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
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly environmentId: string | undefined;
      /** Set while the page has not opened the Connectors of the Bot yet. */
      readonly connectors?: BotConnectorsRequest;
      readonly outside?: string;
      /** What the person is asked there. */
      readonly decision?: string;
    }
  | { readonly kind: "new-bot"; readonly environmentId: string | undefined }
  /** The Bot that the first message makes (ADR-0118). */
  | { readonly kind: "first-bot"; readonly environmentId: string | undefined }
  /** Signs in to a connection again or reviews it, for the native Settings window. */
  | {
      readonly kind: "connector";
      readonly connectionId: string;
      readonly environmentId: string | undefined;
    }
  | {
      readonly kind: "local-task";
      readonly botId: string;
      readonly environmentId: string | undefined;
      readonly taskId: string;
    }
  /** An invitation, a request to join, or an ownership transfer of a Workspace. */
  | { readonly kind: "workspace-request"; readonly requestId: string }
  | { readonly kind: "new-workspace" }
  | {
      readonly kind: "explainers";
      readonly requested: string;
      readonly followUpId: string | undefined;
    }
  | {
      readonly kind: "workspaces";
      readonly requested: string;
      readonly settings: WorkspaceSettingsPage | undefined;
      readonly resource: LinkedWorkspaceResource | undefined;
      readonly tab: "projects" | "documents" | "explainers" | undefined;
      readonly sharedExplainer: string | undefined;
      readonly taskLabel: string | undefined;
      readonly taskStatus: string | undefined;
      readonly taskView: string | undefined;
    }
  | { readonly kind: "home" };

/** `bot` value that opens New Bot instead of an existing Bot. */
const NEW_BOT = "new";
/** `workspaces` value that opens New Workspace over the window; matches `is_dialog_route` in `sigo-web-surface-client`. */
const NEW_WORKSPACE = "new";
/** `bot` value for the Bot of a computer that has none yet. */
const FIRST_BOT = "first";

/** Web surface route of one Bot; matches `bot_route` in `sigo-shell-client`, so its sidebar row shows as selected. */
export function desktopBotRoute(botId: string, environmentId: string, outside?: string): string {
  return `/?${new URLSearchParams({ bot: botId, env: environmentId, ...(outside && { outside }) }).toString()}`;
}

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
  if (botId === NEW_BOT) return { kind: "new-bot", environmentId };
  if (botId === FIRST_BOT) return { kind: "first-bot", environmentId };
  // Matches `local_task_route` in `sigo-shell-client`. A Task that its owner supervises has an empty `bot`.
  const taskId = params.get("task");
  if (botId !== null && taskId) return { kind: "local-task", botId, environmentId, taskId };
  if (botId) {
    const { connectors, outside, decision } = botSearchSchema.parse(Object.fromEntries(params));
    return {
      kind: "bot",
      botId,
      environmentId,
      ...(connectors && { connectors }),
      ...(outside && { outside }),
      ...(decision && { decision }),
    };
  }

  const connectionId = params.get("connector");
  if (connectionId) return { kind: "connector", connectionId, environmentId };

  const requestId = params.get("request");
  if (requestId) return { kind: "workspace-request", requestId };

  const explainers = params.get("explainers");
  if (explainers) {
    return {
      kind: "explainers",
      requested: explainers,
      followUpId: params.get("followUp") ?? undefined,
    };
  }

  const search = workspaceBrowserSearchSchema.parse(Object.fromEntries(params));
  if (search.workspaces === NEW_WORKSPACE) return { kind: "new-workspace" };
  if (search.workspaces) {
    return {
      kind: "workspaces",
      requested: search.workspaces,
      settings: search.workspaceSettings,
      resource: linkedWorkspaceResource(search),
      tab: search.tab,
      sharedExplainer: search.sharedExplainer,
      taskLabel: search.taskLabel,
      taskStatus: search.taskStatus,
      taskView: search.taskView,
    };
  }

  return { kind: "home" };
}
