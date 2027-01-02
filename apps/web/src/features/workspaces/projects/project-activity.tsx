import { projectEventsCollectionDescriptor } from "@sigo/workspaces/client";
import {
  PROJECT_STATUS_LABELS,
  projectDecisionSchema,
  projectEvidenceEventSchema,
  projectEvidenceSchema,
  projectOutcomeSchema,
  projectStatusSchema,
  type ProjectEvent,
} from "@sigo/workspaces/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { z } from "zod";

import { WorkspaceActivityRow } from "../../tasks/workspace-activity-row.tsx";
import type { WorkspaceTasksContextValue } from "../../tasks/workspace-tasks-sync-context.tsx";

const repositoryListSchema = z.array(z.string());

function parseValue<T>(schema: z.ZodType<T>, value: string | null): T | undefined {
  if (!value) return undefined;
  try {
    return schema.parse(JSON.parse(value));
  } catch {
    return undefined;
  }
}

function evidenceText(value: string | null) {
  const event = parseValue(projectEvidenceEventSchema, value);
  // Earlier records contain only the evidence row. A live title could describe a later edit.
  const evidence = event?.evidence ?? parseValue(projectEvidenceSchema, value);
  if (!evidence) return "";
  const label =
    evidence.kind === "document"
      ? (event?.documentTitle ?? `Document ${evidence.documentId}`)
      : evidence.kind === "link"
        ? evidence.url
        : `${evidence.command} (${evidence.summary})`;
  const outcome = event?.outcomeSentence ?? `outcome ${evidence.outcomeId}`;
  return ` for ${outcome} - ${label}`;
}

function outcomeText(value: string | null) {
  const outcome = parseValue(projectOutcomeSchema, value);
  return outcome?.sentence ?? "";
}

function outcomeChange(fromValue: string | null, toValue: string | null) {
  const before = parseValue(projectOutcomeSchema, fromValue);
  const after = parseValue(projectOutcomeSchema, toValue);
  if (!before || !after) return "Changed an outcome";
  const changes = [];
  if (before.sentence !== after.sentence) {
    changes.push(`Changed the outcome from ${before.sentence} to ${after.sentence}`);
  }
  if (before.note !== after.note) {
    changes.push(
      `Changed the note for ${after.sentence} from ${before.note || "none"} to ${after.note || "none"}`,
    );
  }
  return changes.join(". ");
}

function repositoryOrder(repositories: string[]) {
  return repositories.map((repo, index) => (index === 0 ? `${repo} (default)` : repo)).join(", ");
}

function repositoryChange(fromValue: string | null, toValue: string | null) {
  const previous = parseValue(repositoryListSchema, fromValue) ?? [];
  const current = parseValue(repositoryListSchema, toValue) ?? [];
  if (previous.every((repository, index) => current[index] === repository)) {
    return `Added ${current.slice(previous.length).join(", ")}`;
  }
  if (current.every((repository, index) => previous[index] === repository)) {
    return `Removed ${previous.slice(current.length).join(", ")}`;
  }
  return `Changed repositories from ${repositoryOrder(previous)} to ${repositoryOrder(current)}`;
}

function formatProjectEvent(event: ProjectEvent, memberNames: ReadonlyMap<string, string>) {
  const { fromValue, toValue } = event;
  switch (event.kind) {
    case "evidence_added":
      return `Added evidence${evidenceText(toValue)}`;
    case "evidence_removed":
      return `Removed evidence${evidenceText(fromValue)}`;
    case "decision_added":
      return `Decided: ${parseValue(projectDecisionSchema, toValue)?.text ?? ""}`;
    case "decision_updated":
      return `Changed the decision from ${parseValue(projectDecisionSchema, fromValue)?.text ?? ""} to ${parseValue(projectDecisionSchema, toValue)?.text ?? ""}`;
    case "decision_taken_back":
      return `Took back the decision ${parseValue(projectDecisionSchema, fromValue)?.text ?? ""}`;
    case "decision_restored":
      return `Restored the decision ${parseValue(projectDecisionSchema, toValue)?.text ?? ""}`;
    case "outcome_added":
      return `Added the outcome ${outcomeText(toValue)}`;
    case "outcome_updated":
      return outcomeChange(fromValue, toValue);
    case "outcome_moved": {
      const moved = `Moved the outcome ${outcomeText(fromValue)}`;
      const details = event.details;
      return details?.kind === "move"
        ? `${moved} from position ${details.from} to ${details.to}`
        : moved;
    }
    case "outcome_deleted":
      return `Deleted the outcome ${outcomeText(fromValue)}`;
    case "outcome_met":
      return `Marked ${outcomeText(fromValue)} as met`;
    case "outcome_reopened":
      return `Reopened ${outcomeText(fromValue)}`;
    case "status": {
      const status = projectStatusSchema.safeParse(toValue);
      if (!status.success) return "Changed the status";
      const verb = fromValue === null ? "Set the status to" : "Moved to";
      return `${verb} ${PROJECT_STATUS_LABELS[status.data]}`;
    }
    case "lead": {
      const details = event.details?.kind === "lead" ? event.details : undefined;
      const previous = details?.fromName ?? (fromValue && memberNames.get(fromValue));
      const next = details?.toName ?? (toValue && memberNames.get(toValue));
      if (event.actorAccountId === null) {
        const former = previous ?? fromValue ?? "a former member";
        if (details?.reason === "demoted") return `Cleared the lead when ${former} became a Guest`;
        if (details?.reason === "removed")
          return `Cleared the lead when ${former} left the Workspace`;
        return `Cleared the lead (${former})`;
      }
      if (!toValue) return `Cleared the lead (${previous ?? "Former member"})`;
      return fromValue
        ? `Changed the lead from ${previous ?? "Former member"} to ${next ?? "Former member"}`
        : `Gave the lead to ${next ?? "Former member"}`;
    }
    case "target_date":
      if (!toValue) return `Cleared the target date (${fromValue})`;
      return fromValue
        ? `Moved the target from ${fromValue} to ${toValue}`
        : `Set the target to ${toValue}`;
    case "goal":
      if (!toValue) return `Cleared the goal (${fromValue})`;
      return fromValue
        ? `Changed the goal from ${fromValue} to ${toValue}`
        : `Set the goal to ${toValue}`;
    case "name":
      return fromValue === null
        ? `Created the Project ${toValue ?? ""}`
        : `Changed the name from ${fromValue} to ${toValue ?? ""}`;
    case "repositories":
      return repositoryChange(fromValue, toValue);
    case "deleted":
      return "Deleted the Project";
    case "restored":
      return "Restored the Project";
  }
}

export function ProjectActivity({
  projectId,
  workspaceContext,
}: {
  readonly projectId: string;
  readonly workspaceContext: WorkspaceTasksContextValue;
}) {
  const { members, session } = workspaceContext;
  const { items } = useWorkspaceSyncCollection(session, projectEventsCollectionDescriptor);
  const names = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const events = items
    .filter((event) => event.projectId === projectId)
    .sort(
      (left, right) =>
        right.createdAt - left.createdAt ||
        (right.ordinal ?? 0) - (left.ordinal ?? 0) ||
        right.id.localeCompare(left.id),
    );

  return (
    <ol className="m-0 list-none p-0">
      {events.map((event) => (
        <WorkspaceActivityRow
          key={event.id}
          slot="project-activity-row"
          eventKind={event.kind}
          createdAt={event.createdAt}
          actor={
            event.actorAccountId
              ? (event.actorName ?? names.get(event.actorAccountId) ?? "Former member")
              : "Sigo"
          }
        >
          {formatProjectEvent(event, names)}
        </WorkspaceActivityRow>
      ))}
    </ol>
  );
}
