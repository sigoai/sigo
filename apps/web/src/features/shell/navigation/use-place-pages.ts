import { useEffect, useState } from "react";

import { botLink, firstBotLink } from "../../bots/bot-links.ts";
import { explainerLink } from "../../explainers/explainer-links.ts";
import type { Place } from "../../inbox/waiting.ts";
import type { PaletteAccount } from "../../preferences/palette-account.ts";
import { workspacePageLink, workspacesLink } from "../../workspaces/workspaces-links.ts";
import type { BotsHome } from "../bots-home.ts";
import { linkOf, RESTORED } from "../restore-location.ts";
import {
  placeOfPage,
  readPlacePages,
  recordPlacePage,
  type PlacePage,
  type PlacePages,
} from "./place-pages.ts";

/**
 * The page that each Place was left on in this tab, else the one this device knew last. The shell mounts once for each
 * account, so the pages of another account never show.
 */
export function usePlacePages(
  account: PaletteAccount,
  /** The page in front, once it can be returned to. */
  page: PlacePage | undefined,
): PlacePages {
  const [pages, setPages] = useState<PlacePages>(() => readPlacePages(account));
  const key = page && JSON.stringify(page);
  const [seen, setSeen] = useState<string>();
  if (page && key !== seen) {
    setSeen(key);
    setPages({ ...pages, [placeOfPage(page)]: page });
  }
  const { origin, accountId } = account;
  useEffect(() => {
    if (key) recordPlacePage({ origin, accountId }, JSON.parse(key));
  }, [key, origin, accountId]);
  return pages;
}

/** The page of a Bot that nobody chose: one that is gone, or whose computer lets nobody in, leads home again. */
export function botsHomeLink(home: BotsHome) {
  if (home.kind !== "open") return { to: "/", search: {} } as const;
  const { environmentId, botId } = home;
  const link = botId ? botLink(environmentId, botId) : firstBotLink(environmentId);
  return { ...link, state: RESTORED };
}

/** Where the icon of each Place leads. A computer that does not trust this browser is not a target. */
export function placeLinks(
  { terminals, workspaces }: PlacePages,
  home: BotsHome,
  trusted: readonly string[],
) {
  const terminal = terminals && trusted.includes(terminals.environmentId) ? terminals : undefined;
  return {
    bots: botsHomeLink(home),
    terminals: terminal
      ? { ...linkOf(terminal), state: { unasked: "/computers" as const } }
      : ({ to: "/computers", search: {} } as const),
    workspaces: workspaces ? workspaceLinkOf(workspaces) : workspacesLink(),
  } satisfies Record<Place, unknown>;
}

function workspaceLinkOf(page: NonNullable<PlacePages["workspaces"]>) {
  if (page.kind === "explainer") return explainerLink(page.explainerId);
  const { kind: _kind, workspaceId, ...content } = page;
  return workspacePageLink(workspaceId, content);
}
