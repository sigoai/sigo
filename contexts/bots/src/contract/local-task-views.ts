// The one place where the state of a Local Task becomes what its cards show (design decision 0208).
import { lentFor } from "@sigo/commands/lending";

import {
  replyWords,
  type AgentRequestAsk,
  type AgentRequestReply,
  type AgentRequestStateView,
  type AgentRequestView,
  type DelegatedAnswerView,
} from "./agent-request-view.ts";
import { formatBotRelativeTime } from "./bot-helpers.ts";
import { missingChanges, type CapturedChanges, type DeliveryChanges } from "./delivery-evidence.ts";
import type {
  FailedQuestionView,
  FailureAnswer,
  FailureCauseView,
  FailureStateView,
} from "./failed-question-view.ts";
import { lentChangesNote } from "./lending-view.ts";
import type {
  AgentRequest,
  KeptWorktree,
  LocalTask,
  TaskAttempt,
  TaskDeliveryRevision,
} from "./local-tasks.ts";
import { checklistItems } from "./review-checklist.ts";
import type {
  AnswerDelivery,
  ComputerOfflineView,
  LeftoverAnswer,
  LeftoverChangesView,
  ResultPlace,
  ReviewAnswer,
  ReviewChangesView,
  ReviewStateView,
  ReviewView,
  TaskComputerView,
} from "./review-view.ts";

export interface LocalTaskViewContext {
  readonly now: number;
  readonly computer: TaskComputerView;
  /** Set while the computer cannot be reached: when the Task was read. */
  readonly offlineSince?: number;
}

/** What this screen knows of a card besides the Task itself. */
export interface CardOnScreen<Answer> {
  readonly delivery: AnswerDelivery<Answer>;
  /** It was open here before it was settled. */
  readonly wasOpen: boolean;
  /** The answer that this screen sent. */
  readonly answeredHere?: Answer;
}

function offlineView(
  context: LocalTaskViewContext,
  delivery: AnswerDelivery<unknown>,
): ComputerOfflineView | undefined {
  return context.offlineSince === undefined
    ? undefined
    : {
        state: "offline",
        computer: context.computer,
        readAgo: lentFor(context.offlineSince, context.now),
        ...(delivery.state === "not_sent" && { notSent: true }),
      };
}

const elsewhere = (screen: CardOnScreen<unknown>) =>
  screen.wasOpen && screen.answeredHere === undefined ? { elsewhere: true } : {};

/** Where the accepted result is, when it is on a branch Sigo made or on none. Only this line tells. */
export function resultPlace(
  task: LocalTask,
  { number }: TaskDeliveryRevision,
): ResultPlace | undefined {
  if (task.acceptedRevision !== number) return undefined;
  const { resultBranch: branch, resultDirectory: folder, resultBranchProblem: problem } = task;
  if (branch !== undefined) {
    return { text: `The result is on branch ${branch}`, copy: { what: "branch", value: branch } };
  }
  if (folder !== undefined) {
    const place = `The result is in ${folder}`;
    return {
      text: problem === undefined ? place : `${place}. ${problem}`,
      copy: { what: "path", value: folder },
    };
  }
  return problem === undefined ? undefined : { text: problem };
}

export function reviewView(
  task: LocalTask,
  revision: TaskDeliveryRevision,
  context: LocalTaskViewContext,
  screen: CardOnScreen<ReviewAnswer["kind"]>,
): ReviewView {
  const attempt = task.attempts.find(({ id }) => id === revision.attemptId);
  const evidence = attempt?.evidence;
  const place = resultPlace(task, revision);
  return {
    taskTitle: task.title,
    revision: revision.number,
    waiting: formatBotRelativeTime(revision.presentedAt, context.now),
    ...(revision.conclusion && { conclusion: revision.conclusion }),
    agentSummary: revision.summary,
    checklist: checklistItems(task, revision),
    changes:
      attempt && evidence
        ? changesView(evidence.changes, lentChangesNote(attempt))
        : { kind: "not_captured" },
    pictures: [],
    review: reviewState(task, revision, context, screen),
    ...(place && { resultPlace: place }),
  };
}

function changesView(changes: DeliveryChanges, note: string | undefined): ReviewChangesView {
  if (changes.kind === "no_repository") return changes;
  if (changes.kind === "not_captured") return { kind: "not_captured", why: changes.why };
  const missing = missingChanges(changes);
  if (changes.totalFiles === 0)
    // Something did change, so "nothing" would be wrong.
    return missing.length === 0
      ? { kind: "none" }
      : { kind: "not_captured", why: missing.join(" ") };
  return {
    kind: "files",
    fileCount: changes.totalFiles,
    added: changes.addedLines,
    removed: changes.removedLines,
    paths: changes.files.map(({ path }) => path),
    ...(missing.length > 0 && { missing }),
    ...(note && { note }),
  };
}

function reviewState(
  task: LocalTask,
  revision: TaskDeliveryRevision,
  context: LocalTaskViewContext,
  screen: CardOnScreen<ReviewAnswer["kind"]>,
): ReviewStateView {
  const ago = (at: number) => formatBotRelativeTime(at, context.now);
  switch (revision.review) {
    case "open":
      return offlineView(context, screen.delivery) ?? { state: "open", delivery: screen.delivery };
    case "accepted":
    case "changes_requested":
      return {
        state: revision.review,
        when: ago(revision.answeredAt ?? revision.presentedAt),
        ...elsewhere(screen),
      };
    case "superseded": {
      const newer = task.revisions.find(({ number }) => number === revision.supersededBy);
      return {
        state: "superseded",
        by: revision.supersededBy ?? revision.number + 1,
        onScreen: screen.wasOpen,
        when: ago(newer?.presentedAt ?? revision.presentedAt),
      };
    }
    case "expired":
      return { state: "expired" };
  }
}

export function failedQuestionView(
  task: LocalTask,
  attempt: TaskAttempt,
  context: LocalTaskViewContext,
  screen: CardOnScreen<FailureAnswer["kind"]>,
): FailedQuestionView {
  return {
    cause: failureCause(task, attempt),
    waiting: formatBotRelativeTime(attempt.endedAt ?? attempt.createdAt, context.now),
    state: failureState(task, attempt, context, screen),
  };
}

function failureCause(task: LocalTask, attempt: TaskAttempt): FailureCauseView {
  const about = { taskTitle: task.title, tries: triesUntil(task, attempt) };
  const said = attempt.endingNote || "No reason was given.";
  if (attempt.state === "canceled") return { kind: "stopped", ...about };
  switch (attempt.failure ?? (attempt.state === "gave_up" ? "gave_up" : "terminal_gone")) {
    case "no_directory":
      return { kind: "worktree", said, ...about };
    case "not_started":
      return { kind: "not_started", said, ...about };
    case "gave_up":
      return {
        kind: "gave_up",
        ...(attempt.endingNote && { said: attempt.endingNote }),
        ...about,
      };
    case "terminal_gone":
      return { kind: "lost", ...about };
  }
}

/** How often the same work failed in the same way, up to this Attempt. */
function triesUntil(task: LocalTask, attempt: TaskAttempt): number {
  let index = task.attempts.findIndex(({ id }) => id === attempt.id);
  let tries = 1;
  while (
    task.attempts[index]?.origin === "restarted" &&
    task.attempts[index - 1]?.failure === attempt.failure
  ) {
    tries += 1;
    index -= 1;
  }
  return tries;
}

function failureState(
  task: LocalTask,
  attempt: TaskAttempt,
  context: LocalTaskViewContext,
  screen: CardOnScreen<FailureAnswer["kind"]>,
): FailureStateView {
  if (isOpenFailure(task, attempt.id))
    return offlineView(context, screen.delivery) ?? { state: "open", delivery: screen.delivery };
  if (task.state === "canceled" && screen.answeredHere !== "cancel_task")
    return { state: "no_longer_needed" };
  const next = task.attempts[task.attempts.findIndex(({ id }) => id === attempt.id) + 1];
  return {
    state: "answered",
    // Nothing but a restart, words for the Bot or a canceled Task settles a failure.
    answer: screen.answeredHere ?? (next?.origin === "restarted" ? "restart" : "tell"),
    when: formatBotRelativeTime(next?.createdAt ?? context.now, context.now),
    ...elsewhere(screen),
  };
}

export function isOpenFailure(task: LocalTask, attemptId: string): boolean {
  return task.openDecisions.some((open) => open.kind === "failure" && open.attemptId === attemptId);
}

export function isOpenRequest(task: LocalTask, requestId: string): boolean {
  return task.openDecisions.some(
    (open) =>
      (open.kind === "question" || open.kind === "guardrail") && open.requestId === requestId,
  );
}

/** `request` may be the last that was read of it: a settled one is not in its Task any more. */
export function agentRequestView(
  task: LocalTask,
  request: AgentRequest,
  context: LocalTaskViewContext,
  screen: CardOnScreen<AgentRequestReply["kind"]> & {
    /** What this screen sent, and when. */
    readonly replied?: { readonly reply: AgentRequestReply; readonly at: number };
  },
): AgentRequestView {
  const { about, agentNotSignedIn, command, files, guardrail, reason } = request;
  return {
    taskTitle: task.title,
    waiting: formatBotRelativeTime(request.askedAt, context.now),
    ...(guardrail !== undefined && { guardrail }),
    ...(reason && { passedOn: reason }),
    // The card says it itself, better than the screen of the agent does.
    about: agentNotSignedIn ? "" : about,
    command,
    files,
    ask: requestAsk(request),
    state: requestState(),
  };

  function requestState(): AgentRequestStateView {
    if (isOpenRequest(task, request.id))
      return offlineView(context, screen.delivery) ?? { state: "open", delivery: screen.delivery };
    const ago = (at: number) => formatBotRelativeTime(at, context.now);
    if (screen.replied) {
      const { reply, at } = screen.replied;
      return { state: "answered", answer: replyWords(request.questions, reply), when: ago(at) };
    }
    if (!request.answer) return { state: "no_longer_needed" };
    const when = ago(request.answeredAt ?? context.now);
    return { state: "answered", answer: request.answer, when, elsewhere: true };
  }
}

function requestAsk({
  kind,
  cut,
  guardrail,
  canApprove,
  questions,
  agentNotSignedIn,
}: AgentRequest): AgentRequestAsk {
  if (agentNotSignedIn) return { kind: "terminal", notSignedIn: true };
  const [first, ...others] = questions;
  if (cut || kind === "screen" || !first) return { kind: "terminal" };
  // A question has nothing to approve, so its options answer it also when a Guardrail stopped it.
  if (guardrail === undefined || kind === "question")
    return {
      kind: "questions",
      questions: [first, ...others],
      permission: kind === "permission",
    };
  return canApprove ? { kind: "approval", question: first.text } : { kind: "terminal" };
}

export function delegatedAnswerView(
  task: LocalTask,
  request: AgentRequest,
  now: number,
  delivery: AnswerDelivery<"correct">,
): DelegatedAnswerView {
  const { about, answer, command, correction, files, reason } = request;
  const attempt = task.attempts.find(({ id }) => id === request.attemptId);
  return {
    requestId: request.id,
    asked: command || files[0]?.path || request.questions[0]?.text || about,
    answer,
    ...(reason && { reason }),
    when: formatBotRelativeTime(request.answeredAt ?? request.askedAt, now),
    ...(correction && { correction: { text: correction, waiting: request.correctionWaiting } }),
    canCorrect:
      (attempt?.state === "running" || attempt?.state === "waiting_for_limit") && !correction,
    delivery,
  };
}

export function leftoverView(
  task: LocalTask,
  kept: KeptWorktree,
  context: LocalTaskViewContext,
  delivery: AnswerDelivery<LeftoverAnswer["kind"]>,
): LeftoverChangesView {
  const { changes, directory, discardToken, reason } = kept;
  const revision =
    task.acceptedRevision ??
    task.revisions.findLast(({ attemptId }) => attemptId === kept.attemptId)?.number ??
    1;
  return {
    revision,
    directory,
    files: changes?.files ?? [],
    fileCount: changes?.totalFiles ?? 0,
    missing: leftoverMissing(changes, discardToken === undefined ? reason : undefined),
    canDiscard: discardToken !== undefined,
    state: offlineView(context, delivery) ?? { state: "open", delivery },
  };
}

function leftoverMissing(
  changes: CapturedChanges | undefined,
  reason: string | undefined,
): readonly string[] {
  return [...(changes ? missingChanges(changes) : []), ...(reason ? [reason] : [])];
}

const MAX_TITLE = 200;

/** What a follow-up Task says when nobody wrote it: which Worktree it goes on in, and why. */
export function followUpTask(
  task: LocalTask,
  kept: KeptWorktree,
): { readonly title: string; readonly description: string } {
  const files = kept.changes?.files.map(({ path }) => `- ${path}`) ?? [];
  const title = Array.from(`Follow-up: ${task.title}`);
  return {
    title:
      title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 3).join("")}...` : title.join(""),
    description: [
      `Go on with what "${task.title}" left in its Worktree after the result was accepted.`,
      ...(files.length > 0 ? ["", "Files that changed after it:", ...files] : []),
    ].join("\n"),
  };
}
