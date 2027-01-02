import { itemRefKey, type ItemRef, parsePageAddress } from "@sigo/commands";
import type { PaletteWebResultItemVm, PaletteWorkspaceItemVm } from "sigo-native";
import { z } from "zod";

import { LOCAL_ACCOUNT_ID, LOCAL_CORE_ID, LOCAL_ENVIRONMENT_ID } from "./palette-registry.ts";
import type { PaletteResultRowVm } from "./palette-types.ts";

/** What names a Palette item. A result row has it, and so does the place in front. */
export type PaletteItemTarget = Pick<
  PaletteResultRowVm,
  "itemKind" | "targetId" | "targetRoute" | "environmentId" | "coreId" | "inboxTarget"
>;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The part of a `<slug>-<shortId>` link that a rename does not change. */
function stableReference(reference: string): string {
  const normalized = reference.toLowerCase();
  return UUID.test(normalized) ? normalized : (normalized.split("-").at(-1) ?? normalized);
}

/** The Workspaces of the account. An address names a Workspace, and a stored item its id. */
export type KnownWorkspaces = readonly Pick<PaletteWorkspaceItemVm, "workspaceId" | "route">[];

function workspaceIdAt(address: string, workspaces: KnownWorkspaces): string | undefined {
  return workspaces.find(({ route }) => {
    const page = parsePageAddress(route);
    return "address" in page && page.address.toLowerCase() === address.toLowerCase();
  })?.workspaceId;
}

/**
 * The Palette item a Web page shows, or `null` for a page the palette cannot list. A list names the
 * `workspaceId` of its pages; without it the address says which of `workspaces` it is.
 */
export function itemRefForRoute(
  route: string,
  workspaces: KnownWorkspaces,
  listedWorkspaceId = "",
): ItemRef | null {
  const page = parsePageAddress(route);
  if (page.kind === "bot") {
    return { kind: "bot", environmentId: page.environmentId, botId: page.botId };
  }
  if (page.kind === "explainer") {
    return { kind: "explainer", accountId: LOCAL_ACCOUNT_ID, explainerId: page.explainerId };
  }
  if (!("address" in page)) return null;
  const workspaceId = listedWorkspaceId || workspaceIdAt(page.address, workspaces);
  if (!workspaceId) return null;
  switch (page.kind) {
    case "task":
      return { kind: "task", workspaceId, taskId: page.taskId };
    case "project":
      return { kind: "project", workspaceId, projectId: stableReference(page.project) };
    case "document":
      return { kind: "document", workspaceId, documentId: stableReference(page.document) };
    default:
      return { kind: "workspace", workspaceId };
  }
}

/**
 * The one key rule of Palette memory and Favorites. Everything that records an item goes through
 * it, so the same item never has two entries.
 */
export function itemRefForPaletteRow(
  item: PaletteItemTarget,
  workspaces: KnownWorkspaces,
  coreInFront = LOCAL_CORE_ID,
): ItemRef | null {
  const environmentId = item.environmentId || LOCAL_ENVIRONMENT_ID;
  const coreId = item.coreId ?? coreInFront;
  switch (item.itemKind) {
    case "space":
      return { kind: "space", environmentId, coreId, spaceId: item.targetId };
    case "terminal":
    case "inbox":
      if (item.inboxTarget && item.inboxTarget.kind !== "terminal") return null;
      return { kind: "terminal", environmentId, coreId, address: item.targetId };
    case "command":
      return { kind: "command", commandId: item.targetId };
    case "settings-page":
      return { kind: "settings-page", pageId: item.targetId };
    case "bot-conversation":
      return { kind: "bot-conversation", environmentId, botId: item.targetId };
    default:
      return itemRefForRoute(item.targetRoute, workspaces);
  }
}

const itemKeySchema = z.tuple([z.string(), z.string()]).rest(z.string());

function parseItemKey(itemId: string): readonly string[] | null {
  try {
    const parsed = itemKeySchema.safeParse(JSON.parse(itemId));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The ids `query_palette` gives the rows of these stored items, each once and in the same order.
 * A page of a Workspace is stored by the reference in its link, so its row is found by its route.
 */
export function rowIdsForItemKeys(
  itemIds: readonly string[],
  webResults: readonly PaletteWebResultItemVm[],
): readonly string[] {
  const pages = new Map<string, string>();
  for (const { kind, id, route, workspaceId } of webResults) {
    const ref = itemRefForRoute(route, [], workspaceId);
    if (ref) pages.set(itemRefKey(ref), `${kind}:${id}`);
  }
  const rowIds = new Set<string>();
  for (const itemId of itemIds) {
    const key = parseItemKey(itemId);
    if (!key) continue;
    // Two cores can use one Space or terminal id, so the id of such a row has all of its key.
    const wholeKey = key[0] === "space" || key[0] === "terminal";
    rowIds.add(pages.get(itemId) ?? (wholeKey ? key.join(":") : `${key[0]}:${key.at(-1)}`));
  }
  return [...rowIds];
}
