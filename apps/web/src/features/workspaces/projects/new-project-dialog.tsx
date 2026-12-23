import { markdownFitsCollabStateLimit } from "@sigo/collab/schema";
import { createProjectOptimistically } from "@sigo/workspaces/client";
import {
  createProjectInputSchema,
  type ProjectStatus,
  type WorkspaceColor,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { ChevronRight, FileText } from "lucide-react";
import { useRef, useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  cn,
} from "../../../ui/index.ts";
import { TaskDueDatePicker, TaskOwnerPicker } from "../../tasks/task-pickers.tsx";
import { TaskRichDescriptionInput } from "../../tasks/task-rich-description-input.tsx";
import { isAppleTaskKeyboard, isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { WORKSPACE_SWATCH } from "../workspace-color-radios.tsx";
import { repositorySuggestions } from "./project-model.ts";
import { ProjectAppearancePicker, ProjectStatusPicker } from "./project-pickers.tsx";
import { ProjectRepositories } from "./project-repositories.tsx";
import { useProjectLifecycleActions } from "./workspace-projects.ts";

export function NewProjectDialog({
  projects,
  onClose,
  onCreate,
}: {
  projects: readonly WorkspaceProject[];
  onClose: () => void;
  onCreate: (project: WorkspaceProject) => void;
}) {
  const { workspace, members, currentAccountId, session, canMutate } = useWorkspaceTasksSession();
  const { recordProjectCreation } = useProjectLifecycleActions();
  const [icon, setIcon] = useState<string | null>(null);
  const [color, setColor] = useState<WorkspaceColor>("tile-1");
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [briefOpen, setBriefOpen] = useState(false);
  const [briefMarkdown, setBriefMarkdown] = useState("");
  const [status, setStatus] = useState<ProjectStatus>("planned");
  const [leadAccountId, setLeadAccountId] = useState<string | null | undefined>(undefined);
  const [targetDate, setTargetDate] = useState<string | null>(null);
  const [repositories, setRepositories] = useState<string[]>([]);
  const [error, setError] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);

  function submit() {
    if (!canMutate || submitted.current) return;
    const parsed = createProjectInputSchema.safeParse({
      id: crypto.randomUUID(),
      name,
      summary,
      ...(briefMarkdown && { briefMarkdown }),
      icon,
      color,
      status,
      leadAccountId,
      targetDate,
      repositories,
    });
    if (!parsed.success) {
      setError(
        parsed.error.issues.some(({ path }) => path[0] === "briefMarkdown")
          ? "Brief reached the 512 KB limit. Remove some content before creating the Project."
          : "Enter a valid Project name and summary.",
      );
      return;
    }
    if (briefMarkdown && !markdownFitsCollabStateLimit(briefMarkdown)) {
      setError("Brief reached the 512 KB limit. Remove some content before creating the Project.");
      return;
    }
    submitted.current = true;
    const handle = createProjectOptimistically(session, parsed.data, currentAccountId);
    void handle.confirmed.catch(() => undefined);
    recordProjectCreation(handle.mutationId, handle.project);
    onCreate(handle.project);
  }

  return (
    <Dialog
      open={canMutate}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        anchor="top"
        size="wide"
        className="gap-0 overflow-y-auto p-0 sm:max-w-170"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (isTaskComposingKey(event)) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (
            isTaskComposingKey(event) ||
            !(event.ctrlKey || event.metaKey) ||
            event.key !== "Enter"
          )
            return;
          event.preventDefault();
          submit();
        }}
      >
        <DialogTitle className="sr-only">New Project</DialogTitle>
        <DialogDescription className="sr-only">
          Create a Project in {workspace.name}.
        </DialogDescription>
        <div className="flex items-center gap-2 px-4 pt-3.5 pr-10 text-body text-fg-muted">
          <span className="inline-flex h-6.5 items-center gap-1.5 rounded-capsule bg-fill-regular px-2 text-label text-fg">
            <span
              aria-hidden="true"
              className={cn("size-2.5 rounded-tile", WORKSPACE_SWATCH[workspace.color])}
            />
            {workspace.name}
          </span>
          <ChevronRight aria-hidden="true" className="size-3" />
          New Project
        </div>
        <form
          className="m-0 flex max-w-none flex-col gap-0"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-2.5 px-5 py-3.5">
            <div className="flex items-center gap-3">
              <ProjectAppearancePicker
                icon={icon}
                color={color}
                onIconChange={setIcon}
                onColorChange={setColor}
              />
              <input
                ref={titleRef}
                aria-label="Project name"
                placeholder="Project name"
                value={name}
                maxLength={120}
                className="min-w-0 flex-1 rounded-inner bg-transparent text-title-lg font-semibold outline-none placeholder:text-fg-subtle focus-visible:ring-1 focus-visible:ring-line-focus"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <input
              aria-label="Summary"
              placeholder="Add a short summary..."
              value={summary}
              maxLength={300}
              className="rounded-inner bg-transparent py-1 text-body text-fg outline-none placeholder:text-fg-subtle focus-visible:ring-1 focus-visible:ring-line-focus"
              onChange={(event) => setSummary(event.target.value)}
            />
            {briefOpen ? (
              <div className="rounded-inner bg-fill-faint px-3 py-2.5">
                <TaskRichDescriptionInput
                  value={briefMarkdown}
                  onChange={setBriefMarkdown}
                  label="Brief"
                  placeholder="Write the goal, context, and what is out of scope..."
                  autoFocus
                />
                <p className="m-0 text-label text-fg-subtle">
                  Bots working this Project's Tasks read this brief.
                </p>
              </div>
            ) : (
              <button
                type="button"
                className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-inner py-1 text-left text-body text-fg-subtle hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                onClick={() => setBriefOpen(true)}
              >
                <FileText aria-hidden="true" className="size-3.5 shrink-0" />
                Write a brief: the goal, context, and what is out of scope
              </button>
            )}
            <div
              role="group"
              aria-label="Project properties"
              className="flex flex-wrap items-center gap-1.5"
            >
              <ProjectStatusPicker value={status} onChange={setStatus} />
              <TaskOwnerPicker
                labelKind="Lead"
                value={leadAccountId === undefined ? currentAccountId : leadAccountId}
                members={members}
                onChange={setLeadAccountId}
              />
              <TaskDueDatePicker
                labelKind="Target date"
                value={targetDate}
                onChange={setTargetDate}
              />
            </div>
            <ProjectRepositories
              value={repositories}
              suggestions={repositorySuggestions(projects)}
              onChange={setRepositories}
            />
            {error && (
              <p role="alert" className="m-0 text-label text-danger">
                {error}
              </p>
            )}
          </div>
          <div className="flex justify-end border-t border-line-hair px-3.5 py-2.5">
            <Button type="submit" variant="primary" disabled={!name.trim()}>
              Create Project
              <kbd aria-hidden="true" className="font-sans text-caption opacity-70">
                {isAppleTaskKeyboard ? "\u2318\u21B5" : "Ctrl\u21B5"}
              </kbd>
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
