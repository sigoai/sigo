import type { z } from "zod";

import type { workspaceBrowserSearchSchema } from "./workspaces-links.ts";

/** The pages of a Workspace that are built, in the order of the list. */
const WORKSPACE_PAGES = ["Tasks", "Projects", "Documents", "Explainers"] as const;
export type WorkspacePage = (typeof WORKSPACE_PAGES)[number];

/** The pages to offer. Not every Service has Explainers. */
export function workspacePages(explainers: boolean): readonly WorkspacePage[] {
  return explainers ? WORKSPACE_PAGES : WORKSPACE_PAGES.filter((page) => page !== "Explainers");
}

/** The page that an address opens, also one that names only the thing on it. */
export function workspacePage({
  tab,
  document,
  project,
  sharedExplainer,
}: Partial<z.infer<typeof workspaceBrowserSearchSchema>>): WorkspacePage {
  if (tab === "explainers" || sharedExplainer) return "Explainers";
  if (tab === "documents" || document) return "Documents";
  return tab === "projects" || project ? "Projects" : "Tasks";
}
