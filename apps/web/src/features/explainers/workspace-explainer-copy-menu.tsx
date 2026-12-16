import type { SharedExplainerVersion } from "@sigo/explainers/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { Box, Ellipsis, Link2, Trash2 } from "lucide-react";
import { useState } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { workspaceExplainerHref } from "./explainer-links.ts";
import { useSetExplainerCopyProject, useShareProjects } from "./use-explainer-sharing.ts";

export function WorkspaceExplainerCopyMenu({
  access,
  workspace,
  page,
  onRemove,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  workspace: Workspace;
  page: SharedExplainerVersion;
  onRemove: () => void;
}) {
  const desktop = useDesktopBridge();
  const [showProjects, setShowProjects] = useState(false);
  const projects = useShareProjects(access, page.entryId, showProjects ? workspace.id : undefined);
  const update = useSetExplainerCopyProject(access, workspace.id, page.entryId);

  async function copyLink() {
    try {
      await (desktop?.clipboard ?? navigator.clipboard).writeText(
        workspaceExplainerHref(workspace.id, page.entryId, access.origin),
      );
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy link");
    }
  }

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="small"
            iconOnly
            variant="ghost"
            aria-label="Explainer actions"
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label="Explainer actions">
          <DropdownMenuItem onSelect={() => void copyLink()}>
            <Link2 aria-hidden="true" /> Copy link
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setShowProjects(true)}>
            <Box aria-hidden="true" /> {page.projectId ? "Change Project…" : "Add to Project…"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            <Trash2 aria-hidden="true" /> Remove from {workspace.name}…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {showProjects && (
        <div className="flex items-center gap-2">
          {projects.isPending ? (
            <span role="status">Loading Project choices</span>
          ) : projects.isError ? (
            <span role="alert">Could not load Project choices.</span>
          ) : (
            <select
              aria-label="Project"
              value={page.projectId ?? ""}
              disabled={update.isPending}
              className="rounded-inner bg-surface-ground px-2 py-1 text-fg ring-1 ring-line"
              onChange={(event) =>
                update.mutate(event.target.value || null, {
                  onSuccess: () => setShowProjects(false),
                })
              }
            >
              <option value="">No Project</option>
              {projects.data?.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <Button type="button" size="small" variant="ghost" onClick={() => setShowProjects(false)}>
            Cancel
          </Button>
          {update.isError && <span role="alert">Could not change Project.</span>}
        </div>
      )}
    </>
  );
}
