import { projectLinkReference, type WorkspaceProject } from "@sigo/workspaces/contract";

import { pageHrefOr } from "../../account/page-location.ts";
import {
  buildWorkspaceResourceShareUrl,
  copyTextToClipboard,
} from "../../tasks/task-detail-helpers.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";

export function useCopyProjectLink(project: WorkspaceProject) {
  const { workspace, serviceOrigin, showInfoToast } = useWorkspaceTasksSession();
  async function copyLink() {
    const href = new URL(pageHrefOr("https://sigo.sh/"));
    const service = href.searchParams.get("service");
    const base = new URL("/", href);
    if (service) base.searchParams.set("service", service);
    const url = buildWorkspaceResourceShareUrl(
      base.href,
      workspace.id,
      { kind: "project", id: projectLinkReference(project) },
      { serviceOrigin },
    );
    try {
      const copied = await copyTextToClipboard(url);
      if (copied) {
        showInfoToast(`Copied link to ${project.name}`);
        return;
      }
    } catch {
      // The clipboard can be unavailable or denied by the browser.
    }
    showInfoToast("Could not copy the Project link.");
  }
  return copyLink;
}
