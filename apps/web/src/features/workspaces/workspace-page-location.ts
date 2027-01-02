import type { Page } from "@sigo/commands";
import type { Workspace } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { use, useEffect } from "react";

import { TabInFrontContext } from "../desktop-host/page-on-screen.ts";
import { usePageLocation } from "../shell/use-page-location.ts";
import { pageLink } from "./workspaces-links.ts";

/** Puts the current address of the Workspace in the URL. Returns whether it is there. */
export function useWorkspaceLocation(
  page: Extract<Page, { address: string } | { kind: "workspaces" }> | undefined,
  workspace: Workspace | undefined,
) {
  const navigate = useNavigate();
  const address = workspace?.address;
  const inFront = use(TabInFrontContext);
  const settled =
    !page || ("address" in page && page.kind !== "workspace" && page.address === address);
  useEffect(() => {
    if (!inFront || !page || !address || settled) return;
    const destination =
      page.kind === "workspaces" || page.kind === "workspace"
        ? { ...page, kind: "tasks" as const, address }
        : { ...page, address };
    void navigate({ ...pageLink(destination), state: true, replace: true });
  }, [address, inFront, page, navigate, settled]);
  const listPage =
    page?.kind === "tasks"
      ? { kind: "tasks" as const, view: page.view, label: page.label, status: page.status }
      : page?.kind === "projects" || page?.kind === "documents" || page?.kind === "sharedExplainers"
        ? { kind: page.kind }
        : undefined;
  const title =
    page?.kind === "projects"
      ? "Projects"
      : page?.kind === "documents"
        ? "Documents"
        : page?.kind === "sharedExplainers"
          ? "Explainers"
          : "Tasks";
  usePageLocation(
    workspace ? `${title} - ${workspace.name}` : "Workspaces - Sigo",
    workspace && listPage
      ? { kind: "workspace", workspaceId: workspace.id, page: listPage }
      : undefined,
    "section",
  );
  return settled;
}
