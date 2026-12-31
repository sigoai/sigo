import {
  hasTaskChecklistChanged,
  orderTaskFindings,
  TASK_FINDING_LABELS,
  type TaskDeliveryCheck,
  type TaskDeliveryFinding,
  type TaskDeliveryRow,
} from "@sigo/tasks/contract";
import { ChevronRight, SquareArrowOutUpRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { VerdictMark } from "../../ui/decision-card-marks.tsx";
import { AgentMark, cn } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import type { TaskActivityRoster } from "./task-activity-people.tsx";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";
import { TaskResultFiles } from "./task-result-files.tsx";
import { TaskResultSource } from "./task-result-source.tsx";
import { decidedByWho, deliveryName, readPullRequest } from "./task-result-words.ts";

// What came of a Task that a person supervises (TaskResult board, Design Decision 0067). What the agent says
// and what Sigo recorded stand apart, each under its own name, because nobody has checked the first.

export const RESULT_ROW_CLASS =
  "-ml-2.5 flex min-h-8 w-fit max-w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2.5 text-left text-body text-fg no-underline outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";
const CAPTION_CLASS =
  "m-0 flex items-center gap-1.75 text-label leading-4 font-medium text-fg-subtle";

export interface TaskResultProps {
  /** The newest first, at least one. */
  readonly deliveries: readonly TaskDeliveryRow[];
  readonly description: string;
  readonly workspaceId: string;
  readonly roster: TaskActivityRoster;
  readonly currentAccountId: string | null;
  readonly now: number;
}

export function TaskResult({
  deliveries: [current, ...earlier],
  description,
  workspaceId,
  roster,
  currentAccountId,
  now,
}: TaskResultProps) {
  const titleId = useId();
  if (!current) return null;
  const { decision, findings } = current;
  const people = { roster, currentAccountId };
  return (
    <section aria-labelledby={titleId} data-slot="task-result" className="text-body text-fg">
      <h2
        id={titleId}
        className="m-0 flex h-7 items-center gap-2 text-body leading-5 font-semibold"
      >
        Result
        <span className="min-w-0 flex-1 truncate font-normal text-fg-subtle">
          {deliveryName(current)}
          {decision?.kind === "accepted" &&
            `, accepted by ${decidedByWho(decision, people, "you")}`}
        </span>
        <ResultTime at={current.deliveredAt} now={now} />
      </h2>
      {decision?.kind === "changes_requested" && (
        <div className="mt-1 mb-3 rounded-card bg-fill-faint px-3.5 py-2.5">
          <p className="m-0 text-label leading-4 text-fg-subtle">
            {decidedByWho(decision, people, "You")} asked for changes
          </p>
          <FeedbackText>{decision.feedback}</FeedbackText>
        </div>
      )}
      <ResultCaption agentName={current.agentName}>
        {`What ${current.agentName} says`}
      </ResultCaption>
      <div className="mt-1 text-body-lg leading-5.5 wrap-anywhere">
        <CommentBody markdown={current.summary} />
      </div>
      <Findings findings={findings} />
      {hasTaskChecklistChanged(description, findings) && (
        <p role="note" className="m-0 mt-1.5 text-fg-muted">
          {findings.length > 0
            ? "The checklist was changed after this. These are the items that the agent was given."
            : "The checklist was added after this, so the agent did not answer it."}
        </p>
      )}
      <Checks checks={current.checks} />
      {current.pullRequest !== null && <PullRequestLink url={current.pullRequest} />}
      <TaskResultFiles workspaceId={workspaceId} files={current.files} />
      <h3 className={cn(CAPTION_CLASS, "mt-4.5")}>What Sigo recorded</h3>
      <TaskResultSource source={current.source} environmentName={current.environmentName} />
      {earlier.length > 0 && (
        <ul
          aria-label="Earlier results"
          className="m-0 mt-2.5 list-none border-0 border-t border-solid border-line-hair p-0 pt-1.5"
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
function FeedbackText({ children }: { readonly children: string }) {
  return (
    <p className="m-0 mt-1 text-body-lg leading-5.5 wrap-anywhere whitespace-pre-wrap text-fg">
      {children}
    </p>
  );
}

function ResultCaption({
  agentName,
  children,
}: {
  readonly agentName: string;
  readonly children: ReactNode;
}) {
  return (
    <h3 className={cn(CAPTION_CLASS, "mt-1.5")}>
      <AgentMark agent={agentName.replaceAll(" ", "-")} fallback="agent" aria-hidden />
      {children}
    </h3>
  );
}

/** What is not met or not verified comes first and is never folded. The marks differ in shape, not only in color. */
function Findings({ findings }: { readonly findings: readonly TaskDeliveryFinding[] }) {
  if (findings.length === 0) return null;
  return (
    <ul aria-label="Checklist" className="m-0 mt-2 list-none p-0">
      {orderTaskFindings(findings).map(({ item, finding, note }, index) => (
        // The same words can be in a checklist twice, and nothing moves in a list that is only read.
        <li
          key={`${String(index)}:${item}`}
          className="flex items-start gap-2.5 py-1.25 text-body-lg leading-5.5"
        >
          <VerdictMark verdict={finding} className="mt-0.75 size-4" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="block">{item}</span>
            {note && (
              <span className="block text-body leading-5 whitespace-pre-wrap text-fg-muted">
                {note}
              </span>
            )}
          </span>
          <span
            className={cn(
              "flex-none text-label leading-5.5",
              finding === "met" ? "text-fg-subtle" : "font-medium text-fg",
            )}
          >
            {TASK_FINDING_LABELS[finding]}
          </span>
        </li>
      ))}
    </ul>
  );
}

const CHECK_LABELS = { passed: "Passed", failed: "Failed", skipped: "Skipped" } as const;

function Checks({ checks }: { readonly checks: readonly TaskDeliveryCheck[] }) {
  if (checks.length === 0) return null;
  return (
    <ul
      aria-label="Checks"
      className="m-0 mt-2 list-none border-0 border-t border-solid border-line-hair p-0 pt-2"
    >
      {checks.map(({ name, result, url }, index) => (
        <li key={`${String(index)}:${name}`} className="flex min-h-7 items-center gap-2.5">
          <span className="min-w-0 flex-1 font-mono text-label wrap-anywhere">{name}</span>
          <span
            className={cn(
              "flex-none text-label",
              result === "passed" ? "text-fg-subtle" : "font-medium text-fg",
            )}
          >
            {CHECK_LABELS[result]}
          </span>
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${name}`}
              title={url}
              className="-mr-2 grid size-7 flex-none place-items-center rounded-capsule text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <SquareArrowOutUpRight aria-hidden="true" className="size-3" strokeWidth={2.2} />
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

function PullRequestLink({ url }: { readonly url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={url}
      className={cn(RESULT_ROW_CLASS, "mt-1")}
    >
      Pull request
      <span className="min-w-0 truncate text-fg-muted">{readPullRequest(url)}</span>
    </a>
  );
}

/** One line that opens in its place. */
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
  const { decision, agentName, summary, findings, checks, pullRequest, files } = delivery;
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
        className={cn(RESULT_ROW_CLASS, "-mr-2.5 w-[calc(100%+1.25rem)] max-w-none")}
      >
        <span className="font-medium">{deliveryName(delivery)}</span>
        <span className="min-w-0 flex-1 truncate text-fg-muted">{outcome}</span>
        <ResultTime at={delivery.deliveredAt} now={now} />
        <ChevronRight
          aria-hidden="true"
          className={cn("size-2.5 flex-none text-fg-subtle", open && "rotate-90")}
          strokeWidth={2.7}
        />
      </button>
      {open && (
        <div className="pt-0.5 pb-2">
          {decision?.kind === "changes_requested" && (
            <FeedbackText>{decision.feedback}</FeedbackText>
          )}
          <ResultCaption agentName={agentName}>{`What ${agentName} said`}</ResultCaption>
          <div className="mt-1 text-body-lg leading-5.5 wrap-anywhere">
            <CommentBody markdown={summary} />
          </div>
          <Findings findings={findings} />
          <Checks checks={checks} />
          {pullRequest !== null && <PullRequestLink url={pullRequest} />}
          <TaskResultFiles workspaceId={workspaceId} files={files} />
        </div>
      )}
    </li>
  );
}
