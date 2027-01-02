import { decideTaskDeliveryOptimistically, type TaskReviewAnswer } from "@sigo/tasks/client";
import {
  assigneeAccountId,
  isStatusCategoryClosed,
  resolveTaskStatus,
  type TaskDeliveryRow,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { copyText } from "../../ui/lib/clipboard.ts";
import { useCopied } from "../../ui/use-copied.ts";
import { isCommentLost } from "./send-task-comment.ts";
import { TaskAssigneePicker } from "./task-assignee-picker.tsx";
import { useTaskCommentDraft } from "./task-comment-drafts.ts";
import { deliveryName } from "./task-result-words.ts";
import { ChangesField, StepButton, StepSurface, useStepGuard } from "./task-review-parts.tsx";
import { describeAccept, taskReviewStep, type TaskReviewStep } from "./task-review-step.ts";
import { UnsentTaskComment } from "./unsent-task-comments.tsx";
import type { NextReview } from "./use-task-steps.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/**
 * The next step of a Task that has a result (DeskTaskDetail board, `review*`; Design Decisions 0067 and 0273). It lies
 * over the end of the page and has the only filled button. Give it the Task as `key`.
 */
export function TaskReviewCard({
  task,
  delivery,
  isUnsent,
  reference,
  statuses,
  next,
  onReviewNext,
  onAllTasks,
  onAssign,
}: {
  readonly task: TaskRow;
  /** The newest one. */
  readonly delivery: TaskDeliveryRow;
  /** Its decision has not reached the Service. */
  readonly isUnsent: boolean;
  /** `PAY-41`. */
  readonly reference: string;
  readonly statuses: readonly TaskStatusRow[];
  /** The next result that waits for this person. */
  readonly next: NextReview | undefined;
  readonly onReviewNext: () => void;
  readonly onAllTasks: () => void;
  readonly onAssign: (accountId: string | null) => void;
}) {
  const { session, members, currentAccountId, canMutate, commentDrafts, isOffline, showInfoToast } =
    useWorkspaceTasksSession();
  const target = `review:${task.id}` as const;
  const draft = useTaskCommentDraft(commentDrafts, target);
  const card = useRef<HTMLElement>(null);
  const { isWriting, setWriting } = useWriting(draft);
  const [acceptedId, setAcceptedId] = useState<string>();
  const roster = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const status = resolveTaskStatus(task.statusId, new Map(statuses.map((it) => [it.id, it])));
  const step = taskReviewStep({
    task,
    isClosed: status !== undefined && isStatusCategoryClosed(status.category),
    delivery,
    // With a connection it is on its way, and there is nothing to tell.
    isUnsent: isUnsent && isOffline,
    wasAcceptedHere: acceptedId === delivery.id,
    currentAccountId,
    roster,
  });
  const asks = step?.kind === "decide";
  useCardFocus(card, { asks, isWriting, isAccepted: acceptedId !== undefined });
  const { read, isNewer, readNewest } = useReadDelivery(delivery, asks);
  const isField = asks && canMutate && isWriting;
  const isGuarded = useStepGuard(
    [step?.kind, delivery.id, isField && "field", isNewer && "newer"].join(" "),
  );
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
    if (answer.decision === "accepted") setAcceptedId(delivery.id);
    void confirmed.catch((error: unknown) => {
      // A refusal is reported through `onMutationRejected`. Here the device could not even keep it.
      if (!isCommentLost(error)) return;
      showInfoToast("Not sent. Sigo could not save it. Try again.");
      if (answer.decision === "changes_requested") setWriting(true);
    });
  }

  if (isField)
    return (
      <StepSurface
        ref={card}
        title={`What should change in ${deliveryName(read)}?`}
        isGuarded={isGuarded}
      >
        {(title, titleId) => (
          <ChangesField
            title={title}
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

  if (asks && canMutate && isNewer)
    return (
      <StepSurface
        ref={card}
        title={newer}
        text="Look at the new result before you decide."
        isGuarded={isGuarded}
        onShortcut={showNewest}
      >
        <StepButton isMain onClick={showNewest}>
          {`Show ${deliveryName(delivery)}`}
        </StepButton>
      </StepSurface>
    );

  // The person may not decide any more, so there is no field that the words could be in.
  const stranded = !asks && draft?.text && (
    <div className="pointer-events-auto mx-4 flex max-w-110 flex-none rounded-card bg-surface-popover shadow-composer">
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
          isGuarded={isGuarded}
          canMutate={canMutate}
          next={next}
          onReviewNext={onReviewNext}
          onAllTasks={onAllTasks}
          onAccept={() => decide({ decision: "accepted" })}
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
 * The card has the keyboard when its page opens (rule A16), when its field closes and when the button that was pressed
 * is gone after `Accept`, unless the person does something else already.
 */
function useCardFocus(
  card: { readonly current: HTMLElement | null },
  {
    asks,
    isWriting,
    isAccepted,
  }: { readonly asks: boolean; readonly isWriting: boolean; readonly isAccepted: boolean },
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
  useEffect(() => {
    if (isAccepted && document.activeElement === document.body)
      card.current?.focus({ preventScroll: true });
  }, [isAccepted, card]);
}

function Step({
  step,
  task,
  delivery,
  reference,
  isGuarded,
  canMutate,
  next,
  onReviewNext,
  onAllTasks,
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
  readonly isGuarded: boolean;
  readonly canMutate: boolean;
  readonly next: NextReview | undefined;
  readonly onReviewNext: () => void;
  readonly onAllTasks: () => void;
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
          title={`${name} waits for your review`}
          text={describeAccept(delivery, task.work)}
          isGuarded={isGuarded}
          onShortcut={canMutate ? onAccept : undefined}
        >
          {canMutate && (
            <>
              <StepButton onClick={onRequestChanges}>{"Request changes\u2026"}</StepButton>
              <StepButton isMain onClick={onAccept}>
                Accept
              </StepButton>
            </>
          )}
        </StepSurface>
      );
    case "teammate":
      return (
        <StepSurface
          ref={ref}
          title={`${name} waits for ${step.name}\u2019s review`}
          text={`Whoever has the Task decides. You can look and comment${canMutate ? ", or take it" : ""}.`}
          isGuarded={isGuarded}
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
          isGuarded={isGuarded}
          onShortcut={canMutate ? onTake : undefined}
        >
          {canMutate && (
            <>
              {assign}
              <StepButton isMain onClick={onTake}>
                Assign to me
              </StepButton>
            </>
          )}
        </StepSurface>
      );
    case "asked":
      return (
        <AskedStep
          ref={ref}
          step={step}
          delivery={delivery}
          reference={reference}
          isGuarded={isGuarded}
        />
      );
    case "accepted":
      return (
        <StepSurface
          ref={ref}
          title={`You accepted ${name}`}
          text={`${step.isUnsent ? "It is sent when you are online. " : ""}${
            next
              ? `Next in review: ${next.task.identifier ? `${next.task.identifier} ` : ""}${next.task.title}`
              : "Nothing else waits for your review"
          }`}
          isGuarded={isGuarded}
          onShortcut={next && onReviewNext}
        >
          {next ? (
            <StepButton isMain hint={next.isNextInList ? "J" : undefined} onClick={onReviewNext}>
              Review next
            </StepButton>
          ) : (
            <StepButton onClick={onAllTasks}>All Tasks</StepButton>
          )}
        </StepSurface>
      );
  }
}

/** Changes were asked for. What comes next happens in a terminal, so the card gives the command for it. */
function AskedStep({
  step,
  delivery: { decision },
  reference,
  isGuarded,
  ref,
}: {
  readonly step: Extract<TaskReviewStep, { kind: "asked" }>;
  readonly delivery: TaskDeliveryRow;
  readonly reference: string;
  readonly isGuarded: boolean;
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
      isGuarded={isGuarded}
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
