import type { TaskDeliveryRow } from "@sigo/tasks/contract";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";

import { AgentMark, cn } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import type { TaskActivityRoster } from "./task-activity-people.tsx";
import type { ChecklistStand } from "./task-checklist-answer.ts";
import { TaskChecklist } from "./task-checklist.tsx";
import { renderInlineMarkdown } from "./task-description-section.tsx";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";
import { PullRequestLink, TaskResultChecks } from "./task-result-checks.tsx";
import { TaskResultFiles } from "./task-result-files.tsx";
import { TaskResultSource } from "./task-result-source.tsx";
import { decidedByWho, deliveryName, RESULT_ROW_CLASS } from "./task-result-words.ts";

// What came of a Task that a person supervises (TaskResult board, Design Decisions 0067 and 0273). The heading names who
// speaks, because nobody has checked what stands below it. What Sigo recorded is apart, under its own name.

export interface TaskResultProps {
  /** The newest first, at least one. */
  readonly deliveries: readonly TaskDeliveryRow[];
  /** Where the verdicts on the checklist are. */
  readonly stand: ChecklistStand;
  readonly workspaceId: string;
  readonly roster: TaskActivityRoster;
  readonly currentAccountId: string | null;
  readonly now: number;
}

export function TaskResult({
  deliveries: [current, ...earlier],
  stand,
  workspaceId,
  roster,
  currentAccountId,
  now,
}: TaskResultProps) {
  const titleId = useId();
  if (!current) return null;
  const { decision, findings, agentName } = current;
  const people = { roster, currentAccountId };
  return (
    <section aria-labelledby={titleId} data-slot="task-result" className="mt-3 text-body text-fg">
      <h2
        id={titleId}
        className="m-0 flex min-h-7 items-center gap-2 text-body leading-5 font-semibold"
      >
        Result
        <span className="flex min-w-0 flex-1 items-center gap-1.75 font-normal text-fg-subtle">
          <AgentMark agent={agentName.replaceAll(" ", "-")} fallback="agent" aria-hidden />
          <span className="min-w-0 truncate">
            {`${deliveryName(current)} by ${agentName}`}
            {decision?.kind === "accepted" &&
              `, accepted by ${decidedByWho(decision, people, "you")}`}
          </span>
        </span>
        <ResultTime at={current.deliveredAt} now={now} />
      </h2>
      {decision?.kind === "changes_requested" && (
        <Feedback by={`${decidedByWho(decision, people, "You")} asked for changes`}>
          {decision.feedback}
        </Feedback>
      )}
      <Claim
        delivery={current}
        workspaceId={workspaceId}
        showsChecklist={stand !== "answered"}
        note={
          stand === "changed"
            ? findings.length > 0
              ? "The checklist was changed after this. These are the items that the agent was given."
              : "The checklist was added after this, so the agent did not answer it."
            : undefined
        }
      />
      <h3 className="m-0 mt-3 border-0 border-t border-solid border-line-hair pt-3 text-label leading-4 font-medium text-fg-subtle">
        Recorded by Sigo
      </h3>
      <TaskResultSource source={current.source} environmentName={current.environmentName} />
      {earlier.length > 0 && (
        <ul
          aria-label="Earlier results"
          className="m-0 mt-2 list-none border-0 border-t border-solid border-line-hair p-0 pt-1.5"
        >
          {earlier.map((delivery) => (
            <EarlierDelivery
              key={delivery.id}
              delivery={delivery}
              people={people}
              workspaceId={workspaceId}
              now={now}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Everything that the agent says about one revision. */
function Claim({
  delivery: { summary, findings, files, checks, pullRequest },
  workspaceId,
  showsChecklist,
  note,
}: {
  readonly delivery: TaskDeliveryRow;
  readonly workspaceId: string;
  readonly showsChecklist: boolean;
  readonly note?: string | undefined;
}) {
  return (
    <>
      <div className="sigo-result-text mt-1 wrap-anywhere">
        <CommentBody markdown={summary} whole />
      </div>
      {note && (
        <p role="note" className="m-0 mt-4 mb-1.5 text-fg-muted">
          {note}
        </p>
      )}
      {showsChecklist && findings.length > 0 && (
        <div className={cn(!note && "mt-2")}>
          <TaskChecklist findings={findings} renderWords={renderInlineMarkdown} />
        </div>
      )}
      <TaskResultFiles workspaceId={workspaceId} files={files} />
      {(checks.length > 0 || pullRequest !== null) && (
        <div className="mt-3">
          <TaskResultChecks checks={checks} />
          {pullRequest !== null && <PullRequestLink url={pullRequest} />}
        </div>
      )}
    </>
  );
}

function ResultTime({ at, now }: { readonly at: number; readonly now: number }) {
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={new Date(at).toLocaleString("en")}
      className="flex-none text-label font-normal text-fg-subtle tabular-nums"
    >
      {formatTaskUpdatedTime(at, now)}
    </time>
  );
}

/** What a person typed, with its lines. */
function Feedback({ by, children }: { readonly by?: string; readonly children: string }) {
  return (
    <div className="mt-1 mb-3 rounded-card bg-fill-faint px-3.5 py-2.5">
      {by && <p className="m-0 mb-1 text-label leading-4 text-fg-subtle">{by}</p>}
      <p className="m-0 text-body-xl leading-6 wrap-anywhere whitespace-pre-wrap text-fg">
        {children}
      </p>
    </div>
  );
}

/** One line that opens in its place. It has its own checklist: the description answers with the newest one only. */
function EarlierDelivery({
  delivery,
  people,
  workspaceId,
  now,
}: {
  readonly delivery: TaskDeliveryRow;
  readonly people: Pick<TaskResultProps, "roster" | "currentAccountId">;
  readonly workspaceId: string;
  readonly now: number;
}) {
  const [open, setOpen] = useState(false);
  const { decision, agentName } = delivery;
  const outcome =
    decision?.kind === "changes_requested"
      ? `${decidedByWho(decision, people, "You")} asked for changes`
      : decision
        ? `Accepted by ${decidedByWho(decision, people, "you")}`
        : "A newer result came before a decision";
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(RESULT_ROW_CLASS, "-mr-2.5 w-[calc(100%+1.25rem)] max-w-none gap-2")}
      >
        <span className="flex-none">
          <span className="font-medium">{deliveryName(delivery)}</span>
          <span className="text-fg-muted"> by {agentName}</span>
        </span>
        <span className="min-w-0 flex-1 truncate text-fg-muted">{outcome}</span>
        <ResultTime at={delivery.deliveredAt} now={now} />
        <ChevronRight
          aria-hidden="true"
          className={cn("size-2.5 flex-none text-fg-subtle", open && "rotate-90")}
          strokeWidth={2.7}
        />
      </button>
      {open && (
        <div className="pt-0.5 pb-1.5">
          {decision?.kind === "changes_requested" && <Feedback>{decision.feedback}</Feedback>}
          <Claim delivery={delivery} workspaceId={workspaceId} showsChecklist />
        </div>
      )}
    </li>
  );
}
