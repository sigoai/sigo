import { FIRST_BOT } from "@sigo/commands/page-routes";
import type {
  SidebarBotItemSliceVm,
  SidebarBotsSliceVm,
  WaitingSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import { stageRoute } from "../web-surface/index.ts";
import { selectionOf } from "./page-selection.ts";
import { type Place, routeParams } from "./places.ts";

export interface PageActions {
  readonly openPage: (tabId: string, route: string, title: string) => void;
  readonly selectPage: (tabId: string) => void;
  /** Puts the terminals in front again, as they were left. */
  readonly showTerminals: () => void;
}

export interface PageToOpen {
  /** The tab it opens in when no tab shows it. */
  readonly tabId: string;
  readonly route: string;
  readonly title: string;
}

/** All Workspaces share one tab, so a step from one to the next keeps the page mounted. */
export const WORKSPACES_TAB = "workspaces";
const EXPLAINERS_ROUTE = "/?explainers=list";

/** The params that name a page. What else is in its route is how far a person got on it. */
const PAGE_KEYS = [
  "bot",
  "env",
  "explainers",
  "workspaces",
  "tab",
  "task",
  "document",
  "project",
  "sharedExplainer",
  "taskView",
  "taskLabel",
  "taskStatus",
  "workspaceSettings",
] as const;

function pageKey(route: string): string {
  const params = routeParams(route);
  return JSON.stringify(PAGE_KEYS.map((key) => params.get(key)));
}

/**
 * Opens a page, or goes back to the tab that shows it already, so nothing on it loads again. The
 * tab of New Bot becomes the page of the Bot made in it, so a tab is found by what it shows.
 */
export function openPageInTab(
  { tabId, route, title }: PageToOpen,
  surface: WebSurfaceSnapshot | undefined,
  actions: Pick<PageActions, "openPage" | "selectPage">,
): void {
  const tab = surface?.openTabs.find((one) => pageKey(one.route) === pageKey(route));
  if (!tab) actions.openPage(tabId, route, title);
  else if (stageRoute(surface) !== tab.route || tab.route === route) actions.selectPage(tab.tabId);
  // It is in front at one question or another page of it, and a press on its row leads out of that.
  else actions.openPage(tab.tabId, route, title);
}

export function botPage(bot: {
  readonly botId: string;
  readonly route: string;
  readonly name: string;
}): PageToOpen {
  return { tabId: `bot:${bot.botId}`, route: bot.route, title: bot.name };
}

export function newBotPage(bots: Pick<SidebarBotsSliceVm, "newBotRoute">): PageToOpen {
  return { tabId: "bot:new", route: bots.newBotRoute, title: "New Bot" };
}

export function firstBotPage(bot: { readonly route: string; readonly name: string }): PageToOpen {
  return { tabId: "bot:first", route: bot.route, title: bot.name };
}

export function workspacePageAt(route: string): PageToOpen {
  return { tabId: WORKSPACES_TAB, route, title: "Workspaces" };
}

export function explainersPage(): PageToOpen {
  return { tabId: "explainers", route: EXPLAINERS_ROUTE, title: "Explainers" };
}

/** The first Bot of this computer, which its page makes with the first message. */
function firstBotHere({ newBotRoute }: SidebarBotsSliceVm): PageToOpen {
  const environmentId = routeParams(newBotRoute).get("env") ?? "";
  const params = new URLSearchParams({ bot: FIRST_BOT, env: environmentId });
  return firstBotPage({ route: `/?${params.toString()}`, name: "Bots" });
}

/** The Bot that has waited longest for the person. What waits is in that order already. */
function longestWaiting(
  { bots }: SidebarBotsSliceVm,
  waiting: WaitingSliceVm | undefined,
): SidebarBotItemSliceVm | undefined {
  for (const { bot: asks } of waiting?.things ?? []) {
    const bot = bots.find(
      ({ botId, environmentId }) => botId === asks?.botId && environmentId === asks.environmentId,
    );
    if (bot) return bot;
  }
  return undefined;
}

/**
 * The Bot that waits longest, else the page that Bots was left on, else its first Bot, else the page
 * that makes one.
 */
export function pageOfBots(
  bots: SidebarBotsSliceVm,
  waiting: WaitingSliceVm | undefined,
  left: string | null | undefined,
): PageToOpen {
  const asks = longestWaiting(bots, waiting);
  if (asks) return botPage(asks);
  const selection = left ? selectionOf(left, []) : null;
  if (left && selection?.kind === "bot") {
    const { botId, environmentId } = selection;
    const open = bots.bots.find(
      (bot) => bot.botId === botId && bot.environmentId === environmentId,
    );
    if (open) return botPage(open);
    // Before the Bots are listed nothing says that it is gone.
    if (bots.bots.length === 0 && !bots.firstBot) {
      return botPage({ botId, route: left, name: "Bots" });
    }
  }
  const bot = bots.bots.find(({ hidden }) => !hidden) ?? bots.bots[0];
  if (bot) return botPage(bot);
  return bots.firstBot ? firstBotPage(bots.firstBot) : firstBotHere(bots);
}

export function pageOfWorkspaces(left: string | null | undefined): PageToOpen {
  if (!left) return workspacePageAt("/?workspaces=open");
  return selectionOf(left, []).kind === "explainers"
    ? { ...explainersPage(), route: left }
    : workspacePageAt(left);
}

/** Where the icon of a Place leads: to the page it was left on (decision 0227). */
export function openPlace(
  place: Place,
  {
    surface,
    bots,
    waiting,
  }: {
    readonly surface: WebSurfaceSnapshot | undefined;
    readonly bots: SidebarBotsSliceVm | undefined;
    readonly waiting: WaitingSliceVm | undefined;
  },
  actions: PageActions,
): void {
  if (place === "terminals") {
    actions.showTerminals();
    return;
  }
  const left = surface?.placePages;
  if (place === "workspaces") {
    openPageInTab(pageOfWorkspaces(left?.workspaces), surface, actions);
  } else if (bots) openPageInTab(pageOfBots(bots, waiting, left?.bots), surface, actions);
}
