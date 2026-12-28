import type { SidebarWorkspaceItemSliceVm } from "sigo-native";

import { routeParams } from "./places.ts";

/** The pages of a Workspace that are built, in the order of the list. */
export const WORKSPACE_PAGES = ["Tasks", "Projects", "Documents", "Explainers"] as const;
export type WorkspacePage = (typeof WORKSPACE_PAGES)[number];

/** The Bot that the first message makes has no ID yet. */
const FIRST_BOT = "first";

/** What a page shows, as the rows of the lists name it. A page of a terminal is not one. */
export type PageSelection =
  | { readonly kind: "none" }
  | { readonly kind: "bot"; readonly environmentId: string; readonly botId: string }
  | { readonly kind: "firstBot"; readonly environmentId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string; readonly page: WorkspacePage }
  | { readonly kind: "explainers" };

const NOTHING: PageSelection = { kind: "none" };

function workspacePage(params: URLSearchParams): WorkspacePage {
  const tab = params.get("tab");
  if (tab === "explainers" || params.has("sharedExplainer")) return "Explainers";
  if (tab === "documents" || params.has("document")) return "Documents";
  return tab === "projects" || params.has("project") ? "Projects" : "Tasks";
}

/**
 * The rows that a page selects. The lists read it from the page in front and never keep it, so a
 * step inside the page moves the row, and a click on a row waits for nothing but its page.
 */
export function selectionOf(
  route: string,
  workspaces: readonly Pick<SidebarWorkspaceItemSliceVm, "workspaceId">[],
): PageSelection {
  const params = routeParams(route);
  const botId = params.get("bot");
  if (botId) {
    const environmentId = params.get("env") ?? "";
    return botId === FIRST_BOT
      ? { kind: "firstBot", environmentId }
      : { kind: "bot", environmentId, botId };
  }
  if (params.get("explainers")) return { kind: "explainers" };
  const requested = params.get("workspaces");
  // The page takes the first one itself.
  const workspaceId = requested === "open" ? workspaces[0]?.workspaceId : requested;
  return workspaceId ? { kind: "workspace", workspaceId, page: workspacePage(params) } : NOTHING;
}

export function workspacePageRoute(workspaceId: string, page: WorkspacePage): string {
  const params = new URLSearchParams({ workspaces: workspaceId });
  if (page !== "Tasks") params.set("tab", page.toLowerCase());
  return `/?${params.toString()}`;
}

/** The settings of a Workspace, which lie over its page. */
export function workspaceSettingsRoute(workspaceId: string, page: "general" | "members"): string {
  const params = new URLSearchParams({ workspaces: workspaceId, workspaceSettings: page });
  return `/?${params.toString()}`;
}
