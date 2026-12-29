import { RESTORED } from "@sigo/commands/page-routes";
import { type Accessor, effect, signal } from "nsh";
import type { SidebarBotsSliceVm, WaitingSliceVm, WebSurfaceSnapshot } from "sigo-native";

import { nativeSidebarActions } from "../sidebar/sidebar-actions.ts";
import {
  botPage,
  openPageInTab,
  pageOfBots,
  pageOfWorkspaces,
  type PageActions,
  type PageToOpen,
} from "./open-place.ts";
import { selectionOf } from "./page-selection.ts";
import { routeParams } from "./places.ts";

/** How long the other computers may take to list the Bot that was open. */
export const OTHER_COMPUTERS_MS = 2_000;
/** How long this computer may take to list its own. It may have to start its Host daemon. */
export const THIS_COMPUTER_MS = 15_000;

/** The web page leads home by itself when a page that nobody asked for now is gone. */
const returnedTo = (page: PageToOpen): PageToOpen => ({ ...page, route: page.route + RESTORED });

/**
 * Bots, where the person left it. A Bot is opened once it is listed: its computer has answered this
 * one before, so that opening it asks nobody to let this computer in. Undefined says to wait.
 */
function botsOnReturn(
  bots: SidebarBotsSliceVm,
  waiting: WaitingSliceVm | undefined,
  left: string | null | undefined,
  waited: number,
): PageToOpen | undefined {
  const selection = left ? selectionOf(left, []) : null;
  if (selection?.kind === "bot") {
    const open = bots.bots.find(
      ({ botId, environmentId }) =>
        botId === selection.botId && environmentId === selection.environmentId,
    );
    if (open) return returnedTo(botPage(open));
  }
  const here = routeParams(bots.newBotRoute).get("env");
  const listed =
    bots.firstBot?.environmentId === here ||
    bots.bots.some(({ environmentId }) => environmentId === here);
  if (!listed && !bots.problem && waited < THIS_COMPUTER_MS) return undefined;
  const elsewhere = selection?.kind === "bot" && selection.environmentId !== here;
  if (elsewhere && waited < OTHER_COMPUTERS_MS) return undefined;
  // Without a list nothing says that a Bot of this computer is gone.
  return pageOfBots(bots, waiting, listed || elsewhere ? null : left);
}

/** The page to open now that the app started, or undefined while it is not known yet. */
export function pageOnReturn(
  surface: WebSurfaceSnapshot,
  bots: SidebarBotsSliceVm,
  waiting: WaitingSliceVm | undefined,
  waited: number,
): PageToOpen | undefined {
  const left = surface.placePages;
  if (surface.opening !== "workspaces") return botsOnReturn(bots, waiting, left.bots, waited);
  const page = pageOfWorkspaces(left.workspaces);
  return left.workspaces ? returnedTo(page) : page;
}

/** Whether the app is still about to open the page that it was left on. */
export function returning(surface: WebSurfaceSnapshot | undefined): boolean {
  return Boolean(surface?.opening);
}

/**
 * Opens the app where it was left (decision 0227): Bots at the first use, and when that page is gone.
 * Whatever the person or a link opens first ends it.
 */
export function useReturnToPlace(
  surface: Accessor<WebSurfaceSnapshot> | undefined,
  bots: Accessor<SidebarBotsSliceVm> | undefined,
  waiting: Accessor<WaitingSliceVm> | undefined,
  actions: Pick<PageActions, "openPage" | "selectPage"> = nativeSidebarActions,
): void {
  if (!surface || !bots) return;
  const waited = signal(0);
  effect(() => {
    const timers = [OTHER_COMPUTERS_MS, THIS_COMPUTER_MS].map((ms) =>
      setTimeout(() => waited.set(ms), ms),
    );
    return () => timers.forEach((timer) => clearTimeout(timer));
  });
  let opened = false;
  effect(() => {
    const now = surface();
    if (!returning(now)) {
      opened = false;
      return;
    }
    if (opened) return;
    const page = pageOnReturn(now, bots(), waiting?.(), waited());
    if (!page) return;
    opened = true;
    openPageInTab(page, now, actions);
  });
}
