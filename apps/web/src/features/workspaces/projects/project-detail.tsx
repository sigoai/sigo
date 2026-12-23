import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";

import { Button, Tabs, TabsContent, TabsList, TabsTrigger, cn } from "../../../ui/index.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { projectsLink } from "../workspaces-links.ts";
import { ProjectDeletedSlot } from "./project-deleted-slot.tsx";
import {
  ProjectDetailActions,
  ProjectProperties,
  ProjectTextField,
} from "./project-detail-parts.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { ProjectDocumentsSlot, useProjectDocuments } from "./project-documents-slot.tsx";
import { ProjectCompletionBanner, ProjectOverviewSlot } from "./project-overview-slot.tsx";
import { ProjectAppearancePicker } from "./project-pickers.tsx";
import { ProjectTasksSlot } from "./project-tasks-slot.tsx";
import { ProjectIcon } from "./project-visuals.tsx";
import { useUpdateProject, type emptyProjectMetrics } from "./workspace-projects.ts";

export function ProjectDetail({
  project,
  projects,
  metrics,
}: {
  project: WorkspaceProject;
  projects: readonly WorkspaceProject[];
  metrics: typeof emptyProjectMetrics;
}) {
  const workspaceContext = useWorkspaceTasksSession();
  const { workspace, canMutate, openNewTask } = workspaceContext;
  const [tab, setTab] = useState("overview");
  const update = useUpdateProject();
  const props: ProjectDetailSlotProps = {
    project,
    workspaceContext,
    metrics,
    updateProject: (patch) => update(project.id, patch),
  };
  const { items: workspaceDocuments, documents } = useProjectDocuments(props);
  if (project.deletedAt !== null) return <ProjectDeletedSlot {...props} />;
  return (
    <article
      data-slot="project-detail"
      className={cn(
        "@container min-h-0 flex-1 px-5 pt-3",
        tab === "tasks" ? "flex flex-col overflow-hidden" : "overflow-y-auto",
      )}
    >
      <header data-slot="project-detail-header" className="flex flex-col gap-3.5">
        <div className="flex min-h-6.5 items-center justify-between gap-2">
          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 items-center gap-1.5 text-label text-fg-muted"
          >
            <Link
              {...projectsLink(workspace.id)}
              className="rounded-inner text-fg-muted no-underline hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              Projects
            </Link>
            <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
            <span aria-current="page" className="truncate">
              {project.name}
            </span>
          </nav>
          <div className="flex flex-none items-center gap-1.5">
            <ProjectDetailActions project={project} taskCount={metrics.taskCount} />
            {canMutate && tab === "tasks" && (
              <Button
                size="small"
                variant="primary"
                onClick={() => openNewTask(undefined, project.id)}
              >
                <Plus aria-hidden="true" className="size-3" />
                New Task
              </Button>
            )}
          </div>
        </div>
        <div className="flex items-start gap-3">
          {canMutate ? (
            <ProjectAppearancePicker
              icon={project.icon}
              color={project.color}
              onIconChange={(icon) => props.updateProject({ icon })}
              onColorChange={(color) => props.updateProject({ color })}
            />
          ) : (
            <ProjectIcon icon={project.icon} color={project.color} className="size-8" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <h1
              aria-label={project.name}
              className="m-0 text-title-lg font-semibold wrap-break-word text-fg"
            >
              <ProjectTextField
                key={String(canMutate)}
                label="Project name"
                value={project.name}
                canMutate={canMutate}
                onCommit={(name) => props.updateProject({ name })}
              />
            </h1>
            {(project.summary || canMutate) && (
              <p className="m-0 text-body wrap-break-word text-fg-muted">
                <ProjectTextField
                  key={String(canMutate)}
                  label="Summary"
                  value={project.summary}
                  canMutate={canMutate}
                  onCommit={(summary) => props.updateProject({ summary })}
                />
              </p>
            )}
          </div>
        </div>
        <ProjectProperties {...props} projects={projects} />
        <ProjectCompletionBanner {...props} />
      </header>
      <Tabs
        value={tab}
        onValueChange={setTab}
        className={cn("mt-3.5", tab === "tasks" && "min-h-0 flex-1")}
      >
        <TabsList
          variant="line"
          aria-label="Project tabs"
          className="w-full justify-start border-b border-line-hair pb-1"
        >
          <TabsTrigger value="overview" className="flex-none px-2 font-medium">
            Overview
          </TabsTrigger>
          <TabsTrigger value="tasks" className="flex-none px-2 font-medium">
            Tasks <span className="text-fg-subtle tabular-nums">{String(metrics.taskCount)}</span>
          </TabsTrigger>
          <TabsTrigger value="documents" className="flex-none px-2 font-medium">
            Documents <span className="text-fg-subtle tabular-nums">{documents.length}</span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <ProjectOverviewSlot {...props} />
        </TabsContent>
        <TabsContent value="tasks" className="flex min-h-0 flex-col data-[state=inactive]:hidden">
          <ProjectTasksSlot {...props} />
        </TabsContent>
        <TabsContent value="documents">
          <ProjectDocumentsSlot {...props} items={workspaceDocuments} documents={documents} />
        </TabsContent>
      </Tabs>
    </article>
  );
}
