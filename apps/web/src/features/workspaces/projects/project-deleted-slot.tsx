import { canRestoreProject, projectRestoreDeadline } from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button } from "../../../ui/index.ts";
import { restoreDeadlineLabel } from "../workspace-delete-dialog.tsx";
import { projectsLink } from "../workspaces-links.ts";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { useProjectLifecycleActions } from "./workspace-projects.ts";

export function ProjectDeletedSlot({ project, workspaceContext }: ProjectDetailSlotProps) {
  const { workspace, role, canMutate, currentAccountId } = workspaceContext;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const { restoreProject } = useProjectLifecycleActions();
  if (project.deletedAt === null) return null;

  const date = new Date(project.deletedAt);
  const canRestore =
    canMutate && canRestoreProject({ project, accountId: currentAccountId, role, now });
  const restorable = now < projectRestoreDeadline(project.deletedAt);
  return (
    <article
      data-slot="project-detail"
      aria-label={`Project ${project.name}`}
      className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6 text-center"
    >
      <section
        aria-label="Deleted Project"
        data-slot="project-deleted"
        className="flex flex-col items-center gap-3"
      >
        <h1 className="m-0 text-title-lg font-semibold text-fg">{project.name} was deleted</h1>
        <p className="m-0 text-body text-fg-muted">
          Deleted by {project.deletedByName ?? "a Workspace member"} on{" "}
          <time dateTime={date.toISOString()}>{restoreDeadlineLabel(project.deletedAt)}</time>.{" "}
          {restorable && "It can be restored for 30 days."}
        </p>
        {canRestore && (
          <Button
            variant="primary"
            size="small"
            className="h-7.5 px-3.5 font-semibold"
            onClick={() => restoreProject(project.id)}
          >
            Restore
          </Button>
        )}
        <Link
          {...projectsLink(workspace.address)}
          className="rounded-inner text-fg-muted underline hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          Back to Projects
        </Link>
      </section>
    </article>
  );
}
