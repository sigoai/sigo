import type { TaskDeliveryRow, TaskRow } from "@sigo/tasks/contract";
import type { ReactNode, Ref } from "react";

import { copyText } from "../../ui/lib/clipboard.ts";
import { useCopied } from "../../ui/use-copied.ts";
import { deliveryName } from "./task-result-words.ts";
import { StepButton, StepSurface } from "./task-review-parts.tsx";
import { describeAccept, describeIncluded, type TaskReviewStep } from "./task-review-step.ts";
import type { NextReview } from "./use-task-steps.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the card says and offers for each step. */
export function ReviewStep({
  step,
  task,
  delivery,
  reference,
  isGuarded,
  canMutate,
  next,
  onReviewNext,
  isBesideProject,
  onClose,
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
  readonly isGuarded: boolean;
  readonly canMutate: boolean;
  readonly next: NextReview | undefined;
  readonly onReviewNext: () => void;
  readonly isBesideProject: boolean;
  readonly onClose: () => void;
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
          title={`${name} waits for your review`}
          text={describeAccept(delivery, task.work)}
          also={describeIncluded(included)}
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
          isGuarded={isGuarded}
        >
          {canMutate && step.isMine && (
            <StepButton onClick={onRequestChanges}>{"Request changes\u2026"}</StepButton>
          )}
          <StepButton onClick={() => onOpenTask(above)}>{`Open ${aboveName}`}</StepButton>
        </StepSurface>
      );
    }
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
            <StepButton onClick={onClose}>
              {isBesideProject ? "Back to Project" : "All Tasks"}
            </StepButton>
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
