import { decideTaskDeliveryOptimistically, type TaskReviewAnswer } from "@sigo/tasks/client";
import {
  assigneeAccountId,
  isStatusCategoryClosed,
  resolveTaskStatus,
  selectTaskReview,
  type TaskDeliveryRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useWorkspaceTasks, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { AgentMark } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { useCopied } from "../../ui/use-copied.ts";
import { isCommentLost } from "./send-task-comment.ts";
import { TaskAssigneePicker } from "./task-assignee-picker.tsx";
import { useTaskCommentDraft } from "./task-comment-drafts.ts";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";
import { deliveryName } from "./task-result-words.ts";
import { ChangesField, StepButton, StepSurface } from "./task-review-parts.tsx";
import { describeAccept, taskReviewStep, type TaskReviewStep } from "./task-review-step.ts";
import { UnsentTaskComment } from "./unsent-task-comments.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/**
 * The next step of a Task that has a result (DeskTaskDetail board, `review*`; Design Decision 0067). It stands
 * below what is read and has the only filled button of the page. Give it the Task as `key`.
 */
export function TaskReviewCard({
  task,
  delivery,
  isUnsent,
  reference,
  now,
  onAssign,
  onOpenTask,
}: {
  readonly task: TaskRow;
  /** The newest one. */
  readonly delivery: TaskDeliveryRow;
  /** Its decision has not reached the Service. */
  readonly isUnsent: boolean;
  /** `PAY-41`. */
  readonly reference: string;
  readonly now: number;
  readonly onAssign: (accountId: string | null) => void;
  readonly onOpenTask: (task: TaskRow) => void;
}) {
  const { session, members, currentAccountId, canMutate, commentDrafts, isOffline, showInfoToast } =
    useWorkspaceTasksSession();
  const { items: rows } = useWorkspaceTasks(session);
  const { items: statuses } = useWorkspaceTaskStatuses(session);
  const { reviewedWith, included } = selectTaskReview(task, rows, statuses);
  const target = `review:${task.id}` as const;
  const draft = useTaskCommentDraft(commentDrafts, target);
  const card = useRef<HTMLElement>(null);
  const { isWriting, setWriting } = useWriting(draft);
  const roster = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const status = resolveTaskStatus(task.statusId, new Map(statuses.map((it) => [it.id, it])));
  const step = taskReviewStep({
    task,
    isClosed: status !== undefined && isStatusCategoryClosed(status.category),
    delivery,
    // With a connection it is on its way, and there is nothing to tell.
    isUnsent: isUnsent && isOffline,
    reviewedWith,
    currentAccountId,
    roster,
  });
  const asks = step?.kind === "decide";
  const canSendBack = asks || (step?.kind === "above" && step.isMine);
  useCardFocus(card, asks, isWriting);
  const { read, isNewer, readNewest } = useReadDelivery(delivery, canSendBack);
  const newer = `${deliveryName(delivery)} came in after ${deliveryName(read)}.`;

  function showNewest() {
    readNewest();
    const page = card.current?.closest('[data-slot="task-detail-view"]');
    page?.querySelector('[data-slot="task-result"]')?.scrollIntoView({ block: "start" });
  }

  function decide(answer: TaskReviewAnswer) {
    if (currentAccountId === null) return;
    const { confirmed } = decideTaskDeliveryOptimistically(session, {
      delivery,
      answer,
      actor: { accountId: currentAccountId, name: roster.get(currentAccountId) ?? null },
      statuses,
      onQueued: () => {
        if (answer.decision === "changes_requested") commentDrafts.discard(target);
      },
    });
    setWriting(false);
    void confirmed.catch((error: unknown) => {
      // A refusal is reported through `onMutationRejected`. Here the device could not even keep it.
      if (!isCommentLost(error)) return;
      showInfoToast("Not sent. Sigo could not save it. Try again.");
      if (answer.decision === "changes_requested") setWriting(true);
    });
  }

  if (canSendBack && canMutate && isWriting)
    return (
      <StepSurface ref={card} title={`What should change in ${deliveryName(read)}?`}>
        {(titleId) => (
          <ChangesField
            titleId={titleId}
            value={draft?.text ?? ""}
            problem={isNewer ? `${newer} Look at it first.` : draft?.returned?.problem}
            sendLabel={isNewer ? `Show ${deliveryName(delivery)}` : "Send"}
            onChange={(text) => commentDrafts.write(target, task.id, text)}
            onCancel={() => setWriting(false)}
            onSend={(feedback) =>
              isNewer ? showNewest() : decide({ decision: "changes_requested", feedback })
            }
          />
        )}
      </StepSurface>
    );

  if (canSendBack && canMutate && isNewer)
    return (
      <StepSurface
        ref={card}
        title={newer}
        text="Look at the new result before you decide."
        onShortcut={showNewest}
      >
        <StepButton isMain onClick={showNewest}>
          {`Show ${deliveryName(delivery)}`}
        </StepButton>
      </StepSurface>
    );

  // The person may not decide any more, so there is no field that the words could be in.
  const stranded = !canSendBack && draft?.text && (
    <div className="flex w-full max-w-178 flex-none self-center px-4 pt-2.5 last:pb-4">
      <UnsentTaskComment
        target={target}
        text={draft.text}
        problem={draft.returned?.problem}
        onDiscard={() => commentDrafts.discard(target)}
      />
    </div>
  );
  return (
    <>
      {stranded}
      {step && (
        <Step
          ref={card}
          step={step}
          task={task}
          delivery={delivery}
          reference={reference}
          now={now}
          canMutate={canMutate}
          included={included}
          onOpenTask={onOpenTask}
          onAccept={() => decide({ decision: "accepted", includes: included })}
          onRequestChanges={() => setWriting(true)}
          onTake={() => currentAccountId !== null && onAssign(currentAccountId)}
          assign={
            <TaskAssigneePicker
              value={assigneeAccountId(task.assignee)}
              members={members}
              side="top"
              onChange={onAssign}
              trigger={<StepButton>{"Assign to\u2026"}</StepButton>}
            />
          }
        />
      )}
    </>
  );
}

/** Whether the field for changes is open. Text that came back opens it, and `Cancel` keeps the text. */
function useWriting(draft: ReturnType<typeof useTaskCommentDraft>) {
  const returned = draft?.returned?.mutationIds.join(" ") ?? "";
  const [state, setState] = useState({ isWriting: Boolean(draft?.text), returned });
  if (state.returned !== returned)
    setState({ isWriting: returned !== "" || state.isWriting, returned });
  return {
    isWriting: state.isWriting,
    setWriting: (isWriting: boolean) => setState((before) => ({ ...before, isWriting })),
  };
}

/**
 * The revision that the person has before them. A newer one that comes in while they are asked about it does
 * not take its place, so that nobody decides about a result that they did not see.
 */
function useReadDelivery(newest: TaskDeliveryRow, asks: boolean) {
  const current = { id: newest.id, revision: newest.revision, asks };
  const [read, setRead] = useState(current);
  const isNewer = read.id !== newest.id && read.asks;
  if (!isNewer && (read.id !== newest.id || read.asks !== asks)) setRead(current);
  return { read, isNewer, readNewest: () => setRead(current) };
}

/**
 * The card has the keyboard when its page opens (rule A16) and when its field closes, unless the person does
 * something else already.
 */
function useCardFocus(
  card: { readonly current: HTMLElement | null },
  asks: boolean,
  isWriting: boolean,
) {
  const isOpening = useRef(true);
  const wasWriting = useRef(false);
  useEffect(() => {
    if (isWriting) {
      wasWriting.current = true;
      return;
    }
    if (!wasWriting.current && !(asks && isOpening.current)) return;
    wasWriting.current = false;
    isOpening.current = false;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    card.current?.focus({ preventScroll: true });
  }, [asks, isWriting, card]);
}

function Step({
  step,
  task,
  delivery,
  reference,
  now,
  canMutate,
  included,
  onOpenTask,
  onAccept,
  onRequestChanges,
  onTake,
  assign,
  ref,
}: {
  readonly step: TaskReviewStep;
  readonly task: TaskRow;
  readonly delivery: TaskDeliveryRow;
  readonly reference: string;
  readonly now: number;
  readonly canMutate: boolean;
  readonly included: readonly TaskRow[];
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onAccept: () => void;
  readonly onRequestChanges: () => void;
  readonly onTake: () => void;
  readonly assign: ReactNode;
  readonly ref: Ref<HTMLElement>;
}) {
  const name = deliveryName(delivery);
  switch (step.kind) {
    case "decide":
      return (
        <StepSurface
          ref={ref}
          header={
            <>
              <AgentMark
                agent={delivery.agentName.replaceAll(" ", "-")}
                fallback="agent"
                aria-hidden
                className="size-4.5"
              />
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium text-fg">{delivery.agentName}</span> delivered {name}
              </span>
              <time
                dateTime={new Date(delivery.deliveredAt).toISOString()}
                className="flex-none text-label tabular-nums"
              >
                {formatTaskUpdatedTime(delivery.deliveredAt, now)}
              </time>
            </>
          }
          title={`${name} waits for your review`}
          text={describeAccept(delivery, task.work, included)}
          onShortcut={canMutate ? onAccept : undefined}
        >
          {canMutate && (
            <>
              <StepButton isMain onClick={onAccept}>
                Accept
              </StepButton>
              <StepButton onClick={onRequestChanges}>{"Request changes\u2026"}</StepButton>
            </>
          )}
        </StepSurface>
      );
    case "above": {
      const { above } = step;
      const aboveName = above.identifier ?? above.title;
      return (
        <StepSurface
          ref={ref}
          title={`${name} is reviewed with ${aboveName}`}
          text={
            above.delivery?.state === "open" && !above.work
              ? `${aboveName} has its result now. Accepting it accepts this one too.`
              : `${aboveName} is still being worked on. Its review includes this result.`
          }
        >
          <StepButton onClick={() => onOpenTask(above)}>{`Open ${aboveName}`}</StepButton>
          {canMutate && step.isMine && (
            <StepButton onClick={onRequestChanges}>{"Request changes\u2026"}</StepButton>
          )}
        </StepSurface>
      );
    }
    case "teammate":
      return (
        <StepSurface
          ref={ref}
          title={`${name} waits for ${step.name}\u2019s review`}
          text={`Whoever has the Task decides. You can look and comment${canMutate ? ", or take it" : ""}.`}
        >
          {canMutate && <StepButton onClick={onTake}>Review it myself</StepButton>}
        </StepSurface>
      );
    case "unassigned":
      return (
        <StepSurface
          ref={ref}
          title={`Nobody is asked to review ${name}`}
          text="Whoever has the Task decides about it."
          onShortcut={canMutate ? onTake : undefined}
        >
          {canMutate && (
            <>
              <StepButton isMain onClick={onTake}>
                Assign to me
              </StepButton>
              {assign}
            </>
          )}
        </StepSurface>
      );
    case "asked":
      return <AskedStep ref={ref} step={step} delivery={delivery} reference={reference} />;
    case "accepted_unsent":
      return (
        <StepSurface
          ref={ref}
          title={`You accepted ${name}`}
          text="It is sent when you are online."
        />
      );
  }
}

/** Changes were asked for. What comes next happens in a terminal, so the card gives the command for it. */
function AskedStep({
  step,
  delivery: { decision },
  reference,
  ref,
}: {
  readonly step: Extract<TaskReviewStep, { kind: "asked" }>;
  readonly delivery: TaskDeliveryRow;
  readonly reference: string;
  readonly ref: Ref<HTMLElement>;
}) {
  const { currentAccountId } = useWorkspaceTasksSession();
  const [copied, copy] = useCopied();
  const command = `sigo task start ${reference}`;
  const copyCommand = () =>
    copy(() => copyText(command, `The command was not copied. Run ${command} instead.`));
  const isMine = decision?.accountId === currentAccountId;
  return (
    <StepSurface
      ref={ref}
      title={`${isMine ? "You" : (decision?.name ?? "Someone")} asked for changes`}
      text={
        step.isUnsent
          ? "It is sent when you are online. An agent that starts before that does not get them."
          : `The next agent that starts ${reference} gets them with the Task.`
      }
      onShortcut={step.isUnsent ? undefined : copyCommand}
    >
      {!step.isUnsent && (
        <StepButton isMain title={command} onClick={copyCommand}>
          <span aria-live="polite">{copied ? "Copied" : "Copy command"}</span>
        </StepButton>
      )}
    </StepSurface>
  );
}
