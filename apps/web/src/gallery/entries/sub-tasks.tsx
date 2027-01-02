import {
  DEFAULT_TASK_STATUSES,
  indexLiveTaskChildren,
  selectSubTaskProgress,
  type TaskRow,
} from "@sigo/tasks/contract";
import {
  createWorkspaceProject,
  type Workspace,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";

import { NewTaskDialog } from "../../features/tasks/new-task-dialog.tsx";
import { SubTasksSection } from "../../features/tasks/sub-tasks-section.tsx";
import {
  TaskAncestorBreadcrumbs,
  TaskParentLine,
} from "../../features/tasks/task-ancestor-navigation.tsx";
import { createBlankNewTaskDraft } from "../../features/tasks/task-draft-storage.ts";
import { cn } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const NOW = Date.UTC(2026, 11, 11);
const ORIGIN = "https://gallery.invalid";
const WORKSPACE: Workspace = {
  id: "payments",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  role: "owner",
  memberCount: 3,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};
const MEI: WorkspaceMember = {
  accountId: "mei",
  name: "Mei",
  role: "owner",
  joinedAt: NOW,
  via: "created",
  you: true,
};
const PROJECT = createWorkspaceProject(
  { id: "00000000-0000-4000-8000-000000000040", name: "Payments v2", color: "tile-1" },
  MEI.accountId,
  NOW,
);
const DRAFT = {
  ...createBlankNewTaskDraft(),
  priority: "high" as const,
  assignee: { kind: "member" as const, accountId: MEI.accountId },
};

function noop() {}

function fixtureTask(
  number: number,
  title: string,
  parentNumber: number | null,
  fields: Partial<TaskRow> = {},
): TaskRow {
  return {
    id: String(number),
    number,
    identifier: `PAY-${String(number)}`,
    title,
    statusId: "status_planned",
    priority: "high",
    assignee: { kind: "member" as const, accountId: MEI.accountId },
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: PROJECT.id,
    outcomeId: null,
    parentTaskId: parentNumber === null ? null : String(parentNumber),
    subTaskOrderKey: String(number),
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: MEI.accountId,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    deletedBy: null,
    ...fields,
  };
}

const PARENT = fixtureTask(40, "Safari checkout fixes", null);
const REVIEW = fixtureTask(41, "Fix Safari pay click", 40, {
  statusId: "status_in_review",
  dueDate: "2026-12-12",
});
const FIRST = fixtureTask(33, "Reproduce the reports on Safari 16 and 17", 40, {
  statusId: "status_accepted",
});
const SECOND = fixtureTask(34, "Check the pay window with pop-ups blocked", 40, {
  statusId: "status_accepted",
  priority: "medium",
});
const PLANNED = fixtureTask(45, "Safari 16 Apple Pay sheet fallback", 40, { priority: "medium" });
const CANCELED = fixtureTask(47, "Support Safari 15", 40, {
  statusId: "status_canceled",
  priority: "medium",
});
const BRANCH = fixtureTask(51, "Keep the cart when the pay window is closed", 41, {
  statusId: "status_in_progress",
});
const DEEP = fixtureTask(56, "Keep focus after the pay window closes", 51);
const TASKS = [
  PARENT,
  FIRST,
  SECOND,
  REVIEW,
  PLANNED,
  CANCELED,
  BRANCH,
  DEEP,
  fixtureTask(44, "Add a VoiceOver label with the price", 41, { statusId: "status_accepted" }),
  fixtureTask(49, "Reproduce in Safari 17 with a WebKit trace", 41, { statusId: "status_planned" }),
  fixtureTask(50, "Warn when the pay window is blocked", 40, { number: null, identifier: null }),
];

const SECTIONS = [
  { state: "sub-tasks", title: "Sub-tasks", expanded: ["41"] },
  { state: "parent", title: "Parent", expanded: [] },
  { state: "hide-completed", title: "Hide completed", expanded: ["41"] },
  { state: "all-canceled", title: "All canceled", tasks: [PARENT, CANCELED] },
  { state: "composer", title: "Inline composer", composer: true },
  { state: "composer-first", title: "First sub-task", composer: true, tasks: [PARENT] },
  { state: "guest-sub-tasks", title: "Guest view", expanded: ["41"] },
] as const;
const WIDTHS = ["wide", "narrow"] as const;

function SubTasksGallery() {
  return (
    <>
      {SECTIONS.flatMap((demo) =>
        WIDTHS.map((width) => {
          const tasks = "tasks" in demo ? demo.tasks : TASKS;
          const composerOpen = "composer" in demo;
          return (
            <GalleryState
              key={`${demo.state}-${width}`}
              title={demo.title}
              code={`state=${demo.state} width=${width}`}
            >
              <div
                className={cn(
                  "w-full rounded-panel bg-surface-card p-3",
                  width === "wide" ? "max-w-170" : "max-w-105",
                )}
              >
                <SubTasksSection
                  parent={PARENT}
                  childrenByParent={indexLiveTaskChildren(tasks)}
                  progressByParent={selectSubTaskProgress(tasks, DEFAULT_TASK_STATUSES)}
                  statuses={DEFAULT_TASK_STATUSES}
                  projects={[PROJECT]}
                  members={[MEI]}
                  workspace={WORKSPACE}
                  serviceOrigin={ORIGIN}
                  currentAccountId={MEI.accountId}
                  canMutate={demo.state !== "guest-sub-tasks"}
                  now={NOW}
                  composerOpen={composerOpen}
                  onComposerOpenChange={noop}
                  onOpenTask={noop}
                  onCreate={noop}
                  onCreateBatch={noop}
                  onUpdate={noop}
                  initialExpandedRows={"expanded" in demo ? demo.expanded : []}
                  initialHideCompleted={demo.state === "hide-completed"}
                  initialComposerDraft={{
                    ...DRAFT,
                    title: demo.state === "composer" ? "Say what to do when pop-ups are" : "",
                  }}
                />
              </div>
            </GalleryState>
          );
        }),
      )}
      {WIDTHS.map((width) => (
        <GalleryState key={width} title="Ancestors" code={`state=deep width=${width}`}>
          <nav
            aria-label="Breadcrumb"
            className={cn("flex min-w-0 items-center gap-1.5", width === "narrow" && "w-105")}
          >
            <span className="flex-none">Payments v2</span>
            <TaskAncestorBreadcrumbs
              ancestors={[PARENT, REVIEW, BRANCH, DEEP]}
              foldMiddle={width === "narrow"}
              onOpenTask={noop}
            />
          </nav>
        </GalleryState>
      ))}
      <GalleryState title="Parent information" code="state=sub-task">
        <TaskParentLine
          parent={PARENT}
          taskId={REVIEW.id}
          siblings={indexLiveTaskChildren(TASKS).get(PARENT.id) ?? []}
          statuses={DEFAULT_TASK_STATUSES}
          progress={selectSubTaskProgress(TASKS, DEFAULT_TASK_STATUSES).get(PARENT.id)}
          onOpenTask={noop}
        />
      </GalleryState>
    </>
  );
}

function NewSubTaskGallery() {
  return (
    <GalleryState title="New sub-task" code="state=sub-task">
      <NewTaskDialog
        open
        onOpenChange={noop}
        workspace={WORKSPACE}
        serviceOrigin={ORIGIN}
        statuses={DEFAULT_TASK_STATUSES}
        members={[MEI]}
        projects={[PROJECT]}
        initialParent={PARENT}
        initialDraftOverride={{ ...DRAFT, title: REVIEW.title }}
        onCreate={noop}
      />
    </GalleryState>
  );
}

export const subTaskEntries = {
  "task-sub-tasks": { covers: [], render: SubTasksGallery },
  "task-sub-task-dialog": { covers: [], render: NewSubTaskGallery },
} satisfies GalleryGroup;
