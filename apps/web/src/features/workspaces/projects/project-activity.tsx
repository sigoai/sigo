import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { taskCompletionsCollectionDescriptor, tasksCollectionDescriptor } from "@sigo/tasks/client";
import { formatTaskIdentifier } from "@sigo/tasks/contract";
import { projectEventsCollectionDescriptor } from "@sigo/workspaces/client";
import {
  PROJECT_STATUS_LABELS,
  projectEvidenceSchema,
  projectDecisionSchema,
  projectOutcomeSchema,
  projectStatusSchema,
  type ProjectEvent,
} from "@sigo/workspaces/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { useEffect, useState } from "react";
import { z } from "zod";

import { cn, statusTone } from "../../../ui/index.ts";
import { formatShortDueDate } from "../../tasks/task-glyphs.tsx";
import { WorkspaceActivityRow } from "../../tasks/workspace-activity-row.tsx";
import type { WorkspaceTasksContextValue } from "../../tasks/workspace-tasks-sync-context.tsx";
import { evidenceLabel } from "./project-evidence.tsx";

const repositoryListSchema = z.array(z.string());

function readRepositories(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = repositoryListSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function outcomeSentence(value: string | null): string {
  if (!value) return "";
  try {
    return projectOutcomeSchema.parse(JSON.parse(value)).sentence;
  } catch {
    return "";
  }
}

function decisionText(value: string | null): string {
  if (!value) return "";
  try {
    return projectDecisionSchema.parse(JSON.parse(value)).text;
  } catch {
    return "";
  }
}

function formatProjectEvent(
  event: ProjectEvent,
  memberNames: ReadonlyMap<string, string>,
  documents: ReadonlyMap<string, string>,
): string {
  const actor = event.actorAccountId
    ? (memberNames.get(event.actorAccountId) ?? event.actorName ?? "Former member")
    : "Sigo";
  const { fromValue, toValue } = event;
  switch (event.kind) {
    case "evidence_added":
    case "evidence_removed": {
      const verb = event.kind === "evidence_added" ? "added" : "removed";
      try {
        const evidence = projectEvidenceSchema.parse(JSON.parse(toValue ?? fromValue ?? ""));
        const name = evidence.kind === "document" ? documents.get(evidence.documentId) : undefined;
        const result = evidence.kind === "check" ? ` (${evidence.summary})` : "";
        return `${actor} ${verb} evidence - ${evidenceLabel(evidence, name)}${result}`;
      } catch {
        return `${actor} ${verb} evidence`;
      }
    }
    case "decision_added":
      return `${actor} added the decision ${decisionText(toValue)}`;
    case "decision_updated":
      return `${actor} changed the decision ${decisionText(fromValue)} to ${decisionText(toValue)}`;
    case "decision_taken_back":
      return `${actor} took back the decision ${decisionText(fromValue)}`;
    case "decision_restored":
      return `${actor} restored the decision ${decisionText(toValue)}`;
    case "outcome_added":
      return `${actor} added ${outcomeSentence(toValue)}`;
    case "outcome_updated":
      return `${actor} changed ${outcomeSentence(fromValue)} to ${outcomeSentence(toValue)}`;
    case "outcome_moved":
      return `${actor} moved ${outcomeSentence(fromValue)}`;
    case "outcome_deleted":
      return `${actor} deleted ${outcomeSentence(fromValue)}`;
    case "outcome_met":
      return `${actor} marked ${outcomeSentence(fromValue)} as met`;
    case "outcome_reopened":
      return `${actor} reopened ${outcomeSentence(fromValue)}`;
    case "status": {
      const status = projectStatusSchema.safeParse(toValue);
      if (!status.success) return `${actor} changed the status`;
      const verb = fromValue === null ? "set the status to" : "moved to";
      return `${actor} ${verb} ${PROJECT_STATUS_LABELS[status.data]}`;
    }
    case "lead":
      if (toValue) return `${actor} set the lead to ${memberNames.get(toValue) ?? "Former member"}`;
      return event.actorAccountId === null
        ? `Lead cleared: ${fromValue ?? "Former member"} left the Workspace`
        : `${actor} cleared the lead`;
    case "target_date":
      return toValue
        ? `${actor} set the target date to ${formatShortDueDate(toValue)}`
        : `${actor} cleared the target date`;
    case "name":
      return fromValue === null
        ? `${actor} created the Project`
        : `${actor} renamed the Project to ${toValue ?? ""}`;
    case "repositories": {
      const previous = readRepositories(fromValue);
      const current = readRepositories(toValue);
      const added = current.filter((repository) => !previous.includes(repository));
      const removed = previous.filter((repository) => !current.includes(repository));
      const changes = [
        ...(added.length > 0 ? [`added ${added.join(", ")}`] : []),
        ...(removed.length > 0 ? [`removed ${removed.join(", ")}`] : []),
      ];
      return `${actor} ${changes.join(" and ") || "reordered the repositories"}`;
    }
    case "deleted":
      return `${actor} deleted the Project`;
    case "restored":
      return `${actor} restored the Project`;
  }
}

export function ProjectActivity({
  projectId,
  workspaceContext,
}: {
  readonly projectId: string;
  readonly workspaceContext: WorkspaceTasksContextValue;
}) {
  const { members, session, workspaceKey } = workspaceContext;
  const { items: documents } = useWorkspaceDocuments(session);
  const documentNames = new Map(documents.map(({ id, title }) => [id, title]));
  const { items: projectEvents } = useWorkspaceSyncCollection(
    session,
    projectEventsCollectionDescriptor,
  );
  const { items: completions } = useWorkspaceSyncCollection(
    session,
    taskCompletionsCollectionDescriptor,
  );
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const { items: taskRows } = useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
  const projectTaskIds = new Set(
    taskRows
      .filter((task) => task.projectId === projectId && task.deletedAt === null)
      .map((task) => task.id),
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const names = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const lines = [
    ...projectEvents
      .filter((event) => event.projectId === projectId)
      .map((event) => ({
        id: `project:${event.id}`,
        kind: event.kind,
        createdAt: event.createdAt,
        ordinal: event.ordinal ?? 0,
        text: formatProjectEvent(event, names, documentNames),
        marker:
          event.kind === "status" && event.toValue === "in_progress"
            ? statusTone("active")
            : "text-fg-subtle",
      })),
    ...completions.flatMap((event) => {
      if (!projectTaskIds.has(event.taskId)) return [];
      const number = tasks.get(event.taskId)?.number;
      if (typeof number !== "number") return [];
      const actor = event.actorAccountId
        ? (names.get(event.actorAccountId) ?? event.actorName ?? "Former member")
        : "Sigo";
      return {
        id: `task:${event.id}`,
        kind: "task_completed",
        createdAt: event.createdAt,
        ordinal: 0,
        text: `${actor} completed ${formatTaskIdentifier(workspaceKey, number)}`,
        marker: statusTone("done"),
      };
    }),
  ].sort(
    (left, right) =>
      right.createdAt - left.createdAt ||
      right.ordinal - left.ordinal ||
      right.id.localeCompare(left.id),
  );

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      {lines.length > 0 && (
        <ol className="m-0 flex list-none flex-col gap-3.5 p-0">
          {lines.map((line) => (
            <WorkspaceActivityRow
              key={line.id}
              slot="project-activity-row"
              eventKind={line.kind}
              createdAt={line.createdAt}
              now={now}
              marker={
                <span
                  aria-hidden="true"
                  className={cn("mt-1.25 size-2 shrink-0 rounded-capsule bg-current", line.marker)}
                />
              }
            >
              {line.text}
            </WorkspaceActivityRow>
          ))}
        </ol>
      )}
    </div>
  );
}
