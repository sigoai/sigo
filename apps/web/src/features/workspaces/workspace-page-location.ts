import type { Page } from "@sigo/commands";
import type { Workspace } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { use, useEffect } from "react";

import { TabInFrontContext } from "../desktop-host/page-on-screen.ts";
import { usePageLocation } from "../shell/use-page-location.ts";
import { pageLink } from "./workspaces-links.ts";

export function useWorkspaceLocation(
  page: Extract<Page, { address: string } | { kind: "workspaces" }> | undefined,
  workspace: Workspace | undefined,
) {
  const navigate = useNavigate();
  const address = workspace?.address;
  // The address of the window is the one of the tab in front.
  const inFront = use(TabInFrontContext);
  useEffect(() => {
    if (
      !inFront ||
      !page ||
      !address ||
      ("address" in page && page.kind !== "workspace" && page.address === address)
    )
      return;
    const destination =
      page.kind === "workspaces" || page.kind === "workspace"
        ? { ...page, kind: "tasks" as const, address }
        : { ...page, address };
    void navigate({ ...pageLink(destination), state: true, replace: true });
  }, [address, inFront, page, navigate]);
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
  );
}
