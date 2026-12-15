import { randomUUID } from "node:crypto";

import { evaluateRunInterruption } from "../domain/guardrails.ts";
import { captureWorktreeDiff } from "../infrastructure/git-diff-capture.ts";
import type { CardOperations } from "./bot-task-orchestrator-cards.ts";
import type { ProofOperations } from "./bot-task-orchestrator-proofs.ts";
import type { OrchestratorState, TaskOperations } from "./bot-task-orchestrator-tasks.ts";
import type {
  BotTaskOrchestratorDeps,
  RunFailureEvent,
  RunInterruptionEvent,
} from "./bot-task-orchestrator-types.ts";

export interface RunOperations {
  handleRunInterruption(event: RunInterruptionEvent): Promise<void>;
  handleRunFailure(event: RunFailureEvent): Promise<void>;
  handleRunSucceeded(runId: string, summary?: string): Promise<void>;
  checkActiveRunDurations(): Promise<void>;
}

export function createRunOperations(
  deps: BotTaskOrchestratorDeps,
  state: OrchestratorState,
  getTasks: () => TaskOperations,
  getCards: () => CardOperations,
  getProofs: () => ProofOperations,
): RunOperations {
  async function handleRunInterruption(event: RunInterruptionEvent): Promise<void> {
    const run = deps.taskStore.getRun(event.runId);
    if (
      !run ||
      run.status === "succeeded" ||
      run.status === "failed" ||
      run.status === "canceled"
    ) {
      return;
    }
    if (run.lastPromptKey === event.promptKey) return;

    const task = deps.taskStore.getTask(run.taskId);
    const bot = deps.store.getBot(run.botId);
    if (!task || !bot) return;

    const now = deps.now();
    const runElapsedMs = Math.max(0, now - run.startedAt);
    deps.taskStore.updateRun(run.id, { status: "blocked", lastPromptKey: event.promptKey });

    const terminalRef = {
      environmentId: deps.environmentId,
      coreId: run.coreId,
      address: run.terminalAddress,
      ...(run.spaceId !== undefined && { spaceId: run.spaceId }),
    };

    const asked = event.asked;
    // The agent's own `Yes` and decline, when its adapter named them, answer a guardrail card.
    const approve = asked?.options.find((option) => option.key === "1")?.keys;
    const decline = asked?.options.find((option) => option.key === "esc")?.keys;
    const decision = evaluateRunInterruption({
      autonomyLevel: bot.autonomyLevel,
      guardrails: bot.guardrails,
      promptText: event.promptText,
      runElapsedMs,
      ...(event.actionCommand !== undefined && { actionCommand: event.actionCommand }),
      ...(asked && { options: asked.options, several: asked.questions !== undefined }),
    });

    if (decision.action === "delegate") {
      if (deps.runPort) {
        const keys = decision.keys;
        await (
          keys
            ? deps.runPort.sendRunKeys({ terminal: terminalRef, keys })
            : deps.runPort.sendRunInput({
                terminal: terminalRef,
                text: decision.answer,
                pressEnter: true,
              })
        ).catch(() => undefined);
      }
      deps.taskStore.updateRun(run.id, { status: "running" });

      const delegated = deps.taskStore.insertDelegatedAnswer({
        botId: bot.id,
        taskId: task.id,
        taskNumber: task.number,
        runId: run.id,
        question: event.promptText,
        answer: decision.answer,
        policyReason: decision.policyReason,
        createdAt: now,
      });

      getTasks().appendActivityEntry(
        bot.id,
        `run_${run.id}`,
        {
          kind: "delegated_answer",
          id: `act_${randomUUID().slice(0, 12)}`,
          delegatedAnswerId: delegated.id,
          taskId: task.id,
          taskNumber: task.number,
          question: delegated.question,
          answer: delegated.answer,
          policyReason: delegated.policyReason,
          createdAt: now,
        },
        Math.max(1000, runElapsedMs),
      );

      const latestBot = deps.store.getBot(bot.id);
      if (latestBot) {
        deps.emit({
          kind: "delegated_answer_updated",
          revision: deps.nextRev(),
          botId: bot.id,
          delegatedAnswer: delegated,
          bot: latestBot,
        });
      }
      return;
    }

    if (decision.action === "guardrail") {
      getCards().openDecisionCard({
        botId: bot.id,
        kind: "guardrail",
        intentKey: `${run.id}:${event.promptKey}:${decision.ruleId}`,
        payload: {
          taskId: task.id,
          taskNumber: task.number,
          title: task.title,
          ruleId: decision.ruleId,
          ruleLabel: decision.ruleLabel,
          actionCommand: decision.actionCommand,
          detail: decision.detail,
          terminalRef,
          runId: run.id,
          ...(approve && decline && { approveKeys: approve, declineKeys: decline }),
        },
      });
      return;
    }

    getCards().openDecisionCard({
      botId: bot.id,
      kind: "question",
      intentKey: `${run.id}:${event.promptKey}:question`,
      payload: {
        taskId: task.id,
        taskNumber: task.number,
        title: task.title,
        prompt: decision.prompt,
        options: decision.options,
        allowFreeText: true,
        ...(asked && {
          ...(asked.header && { header: asked.header }),
          ...(asked.questions && { questions: asked.questions }),
          ...(asked.start && { start: asked.start }),
          ...(asked.next && { next: asked.next }),
          ...(asked.submit && { submit: asked.submit }),
        }),
        terminalRef,
        runId: run.id,
      },
    });
  }

  async function handleRunFailure(event: RunFailureEvent): Promise<void> {
    const run = deps.taskStore.getRun(event.runId);
    if (
      !run ||
      run.status === "succeeded" ||
      run.status === "failed" ||
      run.status === "canceled"
    ) {
      return;
    }
    const task = deps.taskStore.getTask(run.taskId);
    const bot = deps.store.getBot(run.botId);
    if (!task || !bot) return;

    const now = deps.now();
    deps.taskStore.updateRun(run.id, {
      status: "failed",
      finishedAt: now,
      exitSummary: event.reason,
    });

    const history = state.runRetryHistory.get(task.id) ?? [];
    history.push(
      event.detail
        ? `Attempt ${run.attempt}: ${event.reason} (${event.detail})`
        : `Attempt ${run.attempt}: ${event.reason}`,
    );
    state.runRetryHistory.set(task.id, history);

    // Retry automatically before escalating to an Error DecisionCard.
    if (task.retryCount < task.maxRetries) {
      const nextRetry = task.retryCount + 1;
      const updated = deps.taskStore.updateTask(task.id, {
        retryCount: nextRetry,
        status: "in_progress",
        updatedAt: now,
      });
      if (updated) {
        getTasks().emitBotAndTask(bot.id, updated);
      }
      getTasks().appendActivityEntry(
        bot.id,
        `retry_${run.id}`,
        {
          kind: "task_event",
          id: `act_${randomUUID().slice(0, 12)}`,
          taskId: task.id,
          taskNumber: task.number,
          summary: `Attempt ${run.attempt} failed (${event.reason}); retrying (${nextRetry}/${task.maxRetries})`,
          createdAt: now,
        },
        Math.max(1000, now - run.startedAt),
      );
      if (deps.runPort) {
        await getTasks()
          .startRunForTask(task.id, {
            ...(run.command !== undefined && { command: run.command }),
            ...(run.worktreePath !== undefined && { cwd: run.worktreePath }),
            ...(run.branch !== undefined && { branch: run.branch }),
          })
          .catch(() => undefined);
      }
      return;
    }

    const terminalRef = {
      environmentId: deps.environmentId,
      coreId: run.coreId,
      address: run.terminalAddress,
      ...(run.spaceId !== undefined && { spaceId: run.spaceId }),
    };

    getCards().openDecisionCard({
      botId: bot.id,
      kind: "error",
      intentKey: `${task.id}:error:${run.attempt}`,
      payload: {
        taskId: task.id,
        taskNumber: task.number,
        title: task.title,
        summary: event.detail ? `${event.reason}: ${event.detail}` : event.reason,
        meta: `Stopped after ${task.retryCount} ${task.retryCount === 1 ? "retry" : "retries"}`,
        tried: history.slice(-5),
        ...(event.logRef !== undefined && { logRef: event.logRef }),
        terminalRef,
        runId: run.id,
      },
    });
  }

  async function handleRunSucceeded(runId: string, summary?: string): Promise<void> {
    const run = deps.taskStore.getRun(runId);
    if (!run || run.status === "succeeded" || run.status === "canceled") return;
    const task = deps.taskStore.getTask(run.taskId);
    if (!task) return;

    const now = deps.now();
    // Capture read-only git changes when the run operated inside a git worktree with uncommitted edits.
    const capturedDiff = run.worktreePath
      ? await captureWorktreeDiff(run.worktreePath).catch(() => undefined)
      : undefined;

    if (capturedDiff && !capturedDiff.unavailable && capturedDiff.totalFiles > 0) {
      deps.taskStore.updateRun(run.id, {
        status: "succeeded",
        finishedAt: now,
        ...(summary !== undefined && { exitSummary: summary }),
      });
      const terminalRef = {
        environmentId: deps.environmentId,
        coreId: run.coreId,
        address: run.terminalAddress,
        ...(run.spaceId !== undefined && { spaceId: run.spaceId }),
      };
      getProofs().submitDeliveryProof({
        botId: task.botId,
        taskId: task.id,
        runId: run.id,
        title: task.title,
        elapsedMs: Math.max(1_000, now - task.createdAt),
        summary: [
          summary?.trim() || `Completed work on ${task.title}`,
          `Changed ${capturedDiff.totalFiles} ${capturedDiff.totalFiles === 1 ? "file" : "files"} (+${capturedDiff.additions} −${capturedDiff.deletions})`,
        ],
        criteria: task.acceptanceCriteria,
        checks: ["Changes captured"],
        media: [],
        preview: {
          state: "unavailable",
          note: "No live preview server detected for this task",
        },
        files: capturedDiff.files,
        additions: capturedDiff.additions,
        deletions: capturedDiff.deletions,
        totalFiles: capturedDiff.totalFiles,
        terminalRef,
      });
      return;
    }

    const updated = deps.store.sqlite.transaction((tx) => {
      deps.taskStore.updateRun(
        run.id,
        {
          status: "succeeded",
          finishedAt: now,
          ...(summary !== undefined && { exitSummary: summary }),
        },
        tx,
      );
      return deps.taskStore.updateTask(
        task.id,
        {
          status: "done",
          waitingReason: null,
          read: false,
          completedAt: now,
          updatedAt: now,
        },
        tx,
      );
    });
    if (updated) {
      getTasks().emitBotAndTask(task.botId, updated);
    }
  }

  async function checkActiveRunDurations(): Promise<void> {
    const activeRuns = deps.taskStore.listActiveRuns();
    const now = deps.now();
    for (const run of activeRuns) {
      if (run.status !== "running") continue;
      const bot = deps.store.getBot(run.botId);
      if (!bot) continue;
      const durationRule = bot.guardrails.find(
        (rule) => rule.id === "max_run_duration" && rule.enabled,
      );
      if (!durationRule) continue;
      const limitMs = durationRule.maxDurationMs;
      if (limitMs === undefined) continue;
      if (now - run.startedAt >= limitMs) {
        await handleRunInterruption({
          runId: run.id,
          promptText: "Single-session duration limit reached. Continue?",
          promptKey: `max_run_duration:${Math.floor((now - run.startedAt) / limitMs)}`,
        });
      }
    }
  }

  return {
    handleRunInterruption,
    handleRunFailure,
    handleRunSucceeded,
    checkActiveRunDurations,
  };
}
