import { z } from "zod";

import type { Place } from "../../inbox/waiting.ts";
import {
  paletteAccountKey,
  paletteOriginKey,
  type PaletteAccount,
} from "../../preferences/palette-account.ts";
import { lastLocationOf } from "../last-location.ts";
import { id, lastLocationSchemas } from "../location-schemas.ts";

// The page that each Place was left on, so that its icon leads back there (decision 0227). Ids only, one value for
// each Service and account in `localStorage`. It is cleared together with the last location.

const PREFIX = "sigo:place-pages:v1:";

const { workspace, explainer, computer, terminal, bot } = lastLocationSchemas;
/** What was open in a Workspace. These are the search params of its address. */
const workspaceContent = {
  tab: z.enum(["projects", "documents", "explainers"]).optional(),
  task: id.optional(),
  document: id.optional(),
  project: id.optional(),
  sharedExplainer: id.optional(),
  taskView: id.optional(),
  taskLabel: id.optional(),
  taskStatus: id.optional(),
};
const pageSchemas = {
  bots: bot,
  terminals: z.discriminatedUnion("kind", [computer, terminal]),
  workspaces: z.discriminatedUnion("kind", [workspace.extend(workspaceContent), explainer]),
} satisfies Record<Place, z.ZodType>;
const placePagesSchema = z.object({
  bots: pageSchemas.bots.optional().catch(undefined),
  terminals: pageSchemas.terminals.optional().catch(undefined),
  workspaces: pageSchemas.workspaces.optional().catch(undefined),
});
export type PlacePages = z.infer<typeof placePagesSchema>;
export type PlacePage = NonNullable<PlacePages[Place]>;

const CONTENT_KEYS = [
  "tab",
  "task",
  "document",
  "project",
  "sharedExplainer",
  "taskView",
  "taskLabel",
  "taskStatus",
] as const satisfies readonly (keyof typeof workspaceContent)[];

/** The page that route params and search name, or undefined where nothing of a Place is open. */
export function placePageOf(
  params: Parameters<typeof lastLocationOf>[0],
  search: Parameters<typeof lastLocationOf>[1] & Readonly<Record<string, unknown>>,
): PlacePage | undefined {
  const location = lastLocationOf(params, search);
  if (location?.kind === "computers") return undefined;
  if (location?.kind !== "workspace") return location;
  const content = Object.fromEntries(
    CONTENT_KEYS.flatMap((key) => (search[key] === undefined ? [] : [[key, search[key]]])),
  );
  return pageSchemas.workspaces.safeParse({ ...location, ...content }).data ?? location;
}

export function placeOfPage(page: PlacePage): Place {
  if (page.kind === "bot") return "bots";
  return page.kind === "workspace" || page.kind === "explainer" ? "workspaces" : "terminals";
}

function parse(raw: string | null): PlacePages {
  if (!raw) return {};
  try {
    const { bots, terminals, workspaces } = placePagesSchema.safeParse(JSON.parse(raw)).data ?? {};
    return {
      ...(bots && { bots }),
      ...(terminals && { terminals }),
      ...(workspaces && { workspaces }),
    };
  } catch {
    // A damaged value remembers nothing.
    return {};
  }
}

export function readPlacePages(account: PaletteAccount): PlacePages {
  try {
    return parse(localStorage.getItem(PREFIX + paletteAccountKey(account)));
  } catch {
    // Unreadable storage remembers nothing.
    return {};
  }
}

export function recordPlacePage(account: PaletteAccount, page: PlacePage): void {
  const pages = { ...readPlacePages(account), [placeOfPage(page)]: page };
  try {
    localStorage.setItem(PREFIX + paletteAccountKey(account), JSON.stringify(pages));
  } catch {
    // Without storage the page is remembered until the tab closes.
  }
}

function rewrite(origin: string, keep: (page: PlacePage) => boolean): void {
  const prefix = PREFIX + paletteOriginKey(origin);
  try {
    const keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "");
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue;
      const kept = Object.entries(parse(localStorage.getItem(key))).filter(
        ([, page]) => page !== undefined && keep(page),
      );
      if (kept.length > 0) localStorage.setItem(key, JSON.stringify(Object.fromEntries(kept)));
      else localStorage.removeItem(key);
    }
  } catch {
    // Unavailable storage holds nothing to remove.
  }
}

/** Signing out: no account of the Service keeps a page. */
export function clearPlacePages(origin: string): void {
  rewrite(origin, () => false);
}

/** Lost access to a computer: returning there would ask it for approval again. */
export function forgetPlacePagesOf(origin: string, environmentId: string): void {
  rewrite(origin, (page) => !("environmentId" in page) || page.environmentId !== environmentId);
}
