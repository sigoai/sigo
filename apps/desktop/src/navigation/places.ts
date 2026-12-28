import type { WebSurfaceSnapshot } from "sigo-native";

import { stageRoute } from "../web-surface/index.ts";

/** Where work waits and is found again (decision 0227), in the order of their icons. */
export const PLACES = ["bots", "terminals", "workspaces"] as const;
export type Place = (typeof PLACES)[number];

export const PLACE_NAMES = {
  bots: "Bots",
  terminals: "Terminals",
  workspaces: "Workspaces",
} as const satisfies Readonly<Record<Place, string>>;

/** The query of a page of the Web surface, whose routes are all `/?…`. */
export function routeParams(route: string): URLSearchParams {
  const query = route.indexOf("?");
  return new URLSearchParams(query < 0 ? "" : route.slice(query + 1));
}

/** The Place a page belongs to. No page at all leaves the terminals in front. */
export function placeOfRoute(route: string): Place {
  const params = routeParams(route);
  if (params.has("bot")) return "bots";
  return params.has("workspaces") || params.has("explainers") ? "workspaces" : "terminals";
}

/**
 * The Place in front. It follows from what the window shows and is kept nowhere, so whatever brings
 * a page to the front also moves the navigation. A dialog belongs to the page behind it. While the
 * app opens where it was left, it is the Place that comes.
 */
export function placeInFront(surface: WebSurfaceSnapshot | undefined): Place {
  return surface?.opening ?? placeOfRoute(stageRoute(surface));
}
