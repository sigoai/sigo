import { useEffect, useState } from "react";

import { explainerLink } from "../../explainers/explainer-links.ts";
import type { Place } from "../../inbox/waiting.ts";
import type { PaletteAccount } from "../../preferences/palette-account.ts";
import { workspacePageLink, workspacesLink } from "../../workspaces/workspaces-links.ts";
import { linkOf } from "../restore-location.ts";
import {
  placeOfPage,
  readPlacePages,
  recordPlacePage,
  type PlacePage,
  type PlacePages,
} from "./place-pages.ts";

/**
 * Where the icon of each Place leads: the page it was left on in this tab, else the one this device knew last. The
 * shell mounts once for each account, so the pages of another account never show.
 */
export function usePlacePages(
  account: PaletteAccount,
  /** The page in front, once it can be returned to. */
  page: PlacePage | undefined,
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[],
) {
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
  return placeLinks(pages, trusted);
}

/** A computer that does not trust this browser is not a target: opening it would ask it for approval. */
export function placeLinks(
  { bots, terminals, workspaces }: PlacePages,
  trusted: readonly string[],
) {
  const back = <T extends { readonly environmentId: string }>(page: T | undefined) =>
    page && trusted.includes(page.environmentId) ? page : undefined;
  const bot = back(bots);
  const terminal = back(terminals);
  return {
    bots: bot ? linkOf(bot) : ({ to: "/", search: {} } as const),
    terminals: terminal ? linkOf(terminal) : ({ to: "/computers", search: {} } as const),
    workspaces: workspaces ? workspaceLinkOf(workspaces) : workspacesLink(),
  } satisfies Record<Place, unknown>;
}

function workspaceLinkOf(page: NonNullable<PlacePages["workspaces"]>) {
  if (page.kind === "explainer") return explainerLink(page.explainerId);
  const { kind: _kind, workspaceId, ...content } = page;
  return workspacePageLink(workspaceId, content);
}
