import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { Folder } from "lucide-react";
import type { ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { ProjectIcon } from "../workspaces/projects/project-visuals.tsx";

export function TaskProjectLabel({
  project,
  fallback = "No Project",
}: {
  readonly project: WorkspaceProject | undefined;
  readonly fallback?: string;
}) {
  return (
    <>
      {project ? (
        <ProjectIcon icon={project.icon} color={project.color} className="size-4" />
      ) : (
        <Folder aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
      )}
      <span className="truncate">{project?.name ?? fallback}</span>
    </>
  );
}

/** The Project of a Task as a chip, which opens the Project when the caller can. */
export function TaskProjectChip({
  project,
  onOpen,
  className,
}: {
  readonly project: WorkspaceProject;
  readonly onOpen?: ((project: WorkspaceProject) => void) | undefined;
  readonly className?: string | undefined;
}) {
  const chip = cn(
    "inline-flex max-w-36 flex-none items-center gap-1 rounded-capsule bg-fill-faint px-1.5 text-label text-fg-muted",
    className,
  );
  if (!onOpen)
    return (
      <span className={chip}>
        <TaskProjectLabel project={project} />
      </span>
    );
  return (
    <button
      type="button"
      onClick={() => onOpen(project)}
      className={cn(
        chip,
        "cursor-pointer border-0 outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus",
      )}
    >
      <TaskProjectLabel project={project} />
    </button>
  );
}

interface TaskProjectOptionsProps {
  readonly projects: readonly WorkspaceProject[];
  readonly projectId: string | null;
  readonly onChange: (projectId: string | null) => void;
  readonly emptyLabel?: string;
  readonly keepOpenOnSelect?: boolean;
}

export function TaskProjectOptions({
  projects,
  projectId,
  onChange,
  emptyLabel = "No Project",
  keepOpenOnSelect = false,
}: TaskProjectOptionsProps) {
  const handleSelect = (event: Event) => {
    if (keepOpenOnSelect) event.preventDefault();
  };
  return (
    <DropdownMenuRadioGroup value={projectId ?? ""} onValueChange={(id) => onChange(id || null)}>
      <DropdownMenuRadioItem value="" className="gap-2" onSelect={handleSelect}>
        <TaskProjectLabel project={undefined} fallback={emptyLabel} />
      </DropdownMenuRadioItem>
      {projects.map((project) => (
        <DropdownMenuRadioItem
          key={project.id}
          value={project.id}
          className="gap-2"
          onSelect={handleSelect}
        >
          <TaskProjectLabel project={project} />
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

export function TaskProjectPicker({
  className,
  trigger,
  ...options
}: TaskProjectOptionsProps & {
  readonly className?: string | undefined;
  readonly trigger?: ReactNode;
}) {
  const project = options.projects.find(({ id }) => id === options.projectId);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={project ? `Project: ${project.name}` : "Project"}
            data-slot="task-project-picker"
            className={cn(
              "inline-flex h-6.5 max-w-full cursor-pointer items-center gap-1.5 rounded-capsule border border-line-hair bg-transparent px-2 text-label text-fg outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus",
              project === undefined && "text-fg-muted",
              className,
            )}
          >
            <TaskProjectLabel project={project} fallback="Project" />
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="Select Project" align="start">
        <TaskProjectOptions {...options} projectId={project?.id ?? null} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
