import { normalizeCollabMentionKind, type CollabMentionKind } from "@sigo/collab/schema";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { resolveTaskStatus } from "@sigo/tasks/contract";
import { useWorkspaceTasks, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import {
  projectsCollectionDescriptor,
  useWorkspaceSyncCollection,
} from "@sigo/workspaces/headless";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import type { MouseEvent } from "react";

import {
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import { TaskStatusGlyph } from "../tasks/task-glyphs.tsx";
import { useOptionalCollabMentionNavigation } from "./collab-mention-context.tsx";
import { DocumentIcon } from "./document-icons.tsx";
import { displayDocumentTitle } from "./document-tree-model.ts";
import { ExplainerMentionChip } from "./explainer-mention-chip.tsx";

// Shared live React NodeView for `mentionChip` across Documents, Task descriptions, and Project briefs
// (Decision 0077, ADR-0069, SIGO-799).
// Live title and status subscribe to the Workspace sync replica; deleted targets render cleanly as a
// muted deleted pill instead of a broken link and return live automatically when restored.

function ProjectFolderGlyph({ className }: { readonly className?: string | undefined }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M2.5 3.5h4l1.5 1.5h5.5v7.5h-11z" />
    </svg>
  );
}

function readChipAttrs(props: NodeViewProps): {
  readonly kind: CollabMentionKind;
  readonly targetId: string;
  readonly fallbackLabel: string;
} {
  const kind = normalizeCollabMentionKind(props.node.attrs["kind"]);
  const targetId =
    typeof props.node.attrs["targetId"] === "string" ? props.node.attrs["targetId"] : "";
  const fallbackLabel =
    typeof props.node.attrs["label"] === "string" ? props.node.attrs["label"].trim() : "";
  return { kind, targetId, fallbackLabel };
}

function StaticMentionChip({
  kind,
  targetId,
  fallbackLabel,
}: {
  readonly kind: CollabMentionKind;
  readonly targetId: string;
  readonly fallbackLabel: string;
}) {
  if (kind === "member") {
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-slot="collab-mention-chip"
        data-mention-kind="member"
        data-mention-id={targetId}
        className="sigo-mention-chip-wrap"
      >
        <span className="sigo-mention-chip-member">@{fallbackLabel || "Member"}</span>
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-slot="collab-mention-chip"
      data-mention-kind={kind}
      data-mention-id={targetId}
      className="sigo-mention-chip-wrap"
    >
      <span className="sigo-mention-chip">
        {kind === "task" ? (
          <TaskStatusGlyph size="sm" />
        ) : kind === "project" ? (
          <ProjectFolderGlyph className="size-3 flex-none text-fg-muted" />
        ) : (
          <DocumentIcon icon={null} className="size-3 flex-none text-fg-muted" />
        )}
        <span>{fallbackLabel || "Untitled"}</span>
      </span>
    </NodeViewWrapper>
  );
}

function handleChipNavigate(event: MouseEvent<HTMLButtonElement>, action: () => void): void {
  event.preventDefault();
  event.stopPropagation();
  action();
}

function LiveMentionChip({
  ctx,
  kind,
  targetId,
  fallbackLabel,
}: {
  readonly ctx: WorkspaceTasksContextValue;
  readonly kind: CollabMentionKind;
  readonly targetId: string;
  readonly fallbackLabel: string;
}) {
  const navigation = useOptionalCollabMentionNavigation();
  const docsQuery = useWorkspaceDocuments(ctx.session);
  const tasksQuery = useWorkspaceTasks(ctx.session);
  const statusesQuery = useWorkspaceTaskStatuses(ctx.session);
  const projectsQuery = useWorkspaceSyncCollection(ctx.session, projectsCollectionDescriptor);

  if (kind === "member") {
    const member = ctx.members.find((entry) => entry.accountId === targetId);
    const isRemoved = ctx.members.length > 0 && !member;
    const name = member?.name.trim() || fallbackLabel || "Former member";
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-slot="collab-mention-chip"
        data-mention-kind="member"
        data-mention-id={targetId}
        data-deleted={isRemoved ? "true" : undefined}
        className="sigo-mention-chip-wrap"
      >
        {!isRemoved && navigation ? (
          <button
            type="button"
            title={name}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => handleChipNavigate(event, () => navigation.openMember(targetId))}
            className="sigo-mention-chip-member"
          >
            @{name}
          </button>
        ) : (
          <span
            title={isRemoved ? "Former member" : name}
            className={
              isRemoved
                ? "sigo-mention-chip-member sigo-mention-chip-deleted"
                : "sigo-mention-chip-member"
            }
          >
            @{name}
          </span>
        )}
      </NodeViewWrapper>
    );
  }

  if (kind === "task") {
    const task = tasksQuery.items.find((entry) => entry.id === targetId);
    const isDeleted = tasksQuery.isReady && !task;
    if (isDeleted) {
      return (
        <NodeViewWrapper
          as="span"
          contentEditable={false}
          data-slot="collab-mention-chip"
          data-mention-kind="task"
          data-mention-id={targetId}
          data-deleted="true"
          className="sigo-mention-chip-wrap"
        >
          <span className="sigo-mention-chip sigo-mention-chip-deleted" title="Deleted Task">
            <TaskStatusGlyph size="sm" category="canceled" />
            <span className="line-through">{fallbackLabel || "Deleted Task"}</span>
            <span className="sigo-mention-chip-deleted-badge">Deleted</span>
          </span>
        </NodeViewWrapper>
      );
    }
    const status = task
      ? resolveTaskStatus(
          task.statusId,
          new Map(statusesQuery.items.map((entry) => [entry.id, entry])),
        )
      : undefined;
    const label = task
      ? task.identifier
        ? `${task.identifier} ${task.title}`
        : task.title
      : fallbackLabel || "Task";
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-slot="collab-mention-chip"
        data-mention-kind="task"
        data-mention-id={targetId}
        className="sigo-mention-chip-wrap"
      >
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (task?.identifier && navigation) {
              handleChipNavigate(event, () => navigation.openTask(task.identifier!));
            }
          }}
          className="sigo-mention-chip"
        >
          <TaskStatusGlyph size="sm" status={status} statuses={statusesQuery.items} />
          <span>{label}</span>
          {status && <span className="sigo-mention-chip-meta">{status.name}</span>}
        </button>
      </NodeViewWrapper>
    );
  }

  if (kind === "project") {
    const project = projectsQuery.items.find((entry) => entry.id === targetId);
    const isDeleted = projectsQuery.isReady && (!project || project.deletedAt !== null);
    if (isDeleted) {
      const label = project?.name.trim() || fallbackLabel || "Deleted Project";
      return (
        <NodeViewWrapper
          as="span"
          contentEditable={false}
          data-slot="collab-mention-chip"
          data-mention-kind="project"
          data-mention-id={targetId}
          data-deleted="true"
          className="sigo-mention-chip-wrap"
        >
          <span className="sigo-mention-chip sigo-mention-chip-deleted" title="Deleted Project">
            <ProjectFolderGlyph className="size-3 flex-none text-fg-subtle" />
            <span className="line-through">{label}</span>
            <span className="sigo-mention-chip-deleted-badge">Deleted</span>
          </span>
        </NodeViewWrapper>
      );
    }
    const label = project?.name.trim() || fallbackLabel || "Project";
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-slot="collab-mention-chip"
        data-mention-kind="project"
        data-mention-id={targetId}
        className="sigo-mention-chip-wrap"
      >
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (project && navigation) {
              handleChipNavigate(event, () => navigation.openProject(project));
            }
          }}
          className="sigo-mention-chip"
        >
          <ProjectFolderGlyph className="size-3 flex-none text-fg-muted" />
          <span>{label}</span>
        </button>
      </NodeViewWrapper>
    );
  }

  // Document chip.
  const doc = docsQuery.items.find((entry) => entry.id === targetId);
  const isDeleted = docsQuery.isReady && (!doc || doc.deletedAt !== null);
  if (isDeleted) {
    const label = doc ? displayDocumentTitle(doc.title) : fallbackLabel || "Deleted Document";
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-slot="collab-mention-chip"
        data-mention-kind="document"
        data-mention-id={targetId}
        data-deleted="true"
        className="sigo-mention-chip-wrap"
      >
        <span className="sigo-mention-chip sigo-mention-chip-deleted" title="Deleted Document">
          <DocumentIcon icon={doc?.icon ?? null} className="size-3 flex-none text-fg-subtle" />
          <span className="line-through">{label}</span>
          <span className="sigo-mention-chip-deleted-badge">Deleted</span>
        </span>
      </NodeViewWrapper>
    );
  }

  const label = doc ? displayDocumentTitle(doc.title) : fallbackLabel || "Untitled";
  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-slot="collab-mention-chip"
      data-mention-kind="document"
      data-mention-id={targetId}
      className="sigo-mention-chip-wrap"
    >
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          if (doc && navigation) {
            handleChipNavigate(event, () => navigation.openDocument(doc));
          }
        }}
        className="sigo-mention-chip"
      >
        <DocumentIcon icon={doc?.icon ?? null} className="size-3 flex-none text-fg-muted" />
        <span>{label}</span>
      </button>
    </NodeViewWrapper>
  );
}

export function MentionChipNodeView(props: NodeViewProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  const attrs = readChipAttrs(props);
  if (attrs.kind === "explainer") {
    return (
      <NodeViewWrapper
        as="span"
        contentEditable={false}
        data-slot="collab-mention-chip"
        data-mention-kind="explainer"
        data-mention-id={attrs.targetId}
        className="sigo-mention-chip-wrap"
      >
        <ExplainerMentionChip targetId={attrs.targetId} />
      </NodeViewWrapper>
    );
  }
  if (!ctx) {
    return (
      <StaticMentionChip
        kind={attrs.kind}
        targetId={attrs.targetId}
        fallbackLabel={attrs.fallbackLabel}
      />
    );
  }
  return (
    <LiveMentionChip
      ctx={ctx}
      kind={attrs.kind}
      targetId={attrs.targetId}
      fallbackLabel={attrs.fallbackLabel}
    />
  );
}
