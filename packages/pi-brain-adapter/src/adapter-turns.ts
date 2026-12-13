// Turn submission, abort, signal delivery, and compaction for the Pi brain adapter.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type Conversation,
  type EntryId,
  LiveDoc,
  type TaskId,
} from "@earendil-works/pi-durable";
import {
  hasUntrustedContentWrapper,
  type BrainSignalRequest,
  type BrainSignalResult,
  type BrainSubmissionHandle,
  type BrainSubmissionOutcome,
  type BrainSubmissionRequest,
  type CompactionMirrorRecord,
} from "@sigo/bot-tooling";

import type { AdapterCore } from "./adapter-core.ts";
import { SigoBotMetaDoc, SigoBotRegistryDoc } from "./adapter-docs.ts";
import { extractAssistantText, toJsonObject } from "./adapter-utils.ts";
import { SigoToolWakeSignal } from "./tool-bridge.ts";

export interface TurnApi {
  abortBotTurns(botIds: readonly string[]): Promise<void>;
  submitEvent(request: BrainSubmissionRequest): Promise<BrainSubmissionHandle>;
  deliverSignal(request: BrainSignalRequest): Promise<BrainSignalResult>;
  compact(botId: string, instructions?: string): Promise<CompactionMirrorRecord | undefined>;
}

export function createTurnApi(core: AdapterCore): TurnApi {
  return {
    async abortBotTurns(botIds) {
      const conversationIds = new Set(
        botIds.map((botId) => core.botToConversationId.get(botId)).filter((id) => id !== undefined),
      );
      if (conversationIds.size === 0) return;

      // Mark interrupted work while scheduling is paused. Conversation.abort would
      // resume the whole scheduler before the other Bots have been reconciled.
      const { submissions, tasks } = await core.harness.inspect(BACKGROUND_CONTEXT);
      for (const submission of submissions) {
        if (submission.status === "queued" && conversationIds.has(submission.conversationId)) {
          await core.harness.abortSubmission(submission.id, BACKGROUND_CONTEXT);
        }
      }
      for (const { record } of tasks) {
        if (conversationIds.has(record.conversationId)) {
          await core.harness.abortTask(record.id, BACKGROUND_CONTEXT);
        }
      }
    },

    async submitEvent(request) {
      const conversation = await core.requireConversation(request.botId);
      const convNum = Number(conversation.id);
      const explicitTaint = request.metadata?.["tainted"];
      const contentTainted = hasUntrustedContentWrapper(request.content);
      if (explicitTaint === true || contentTainted) {
        core.taintedConversations.add(convNum);
        await core.harness.commit(async (tx) => {
          const meta = await tx.doc(SigoBotMetaDoc, conversation.id);
          meta.tainted = true;
        }, BACKGROUND_CONTEXT);
        await core.options.onTurnTainted?.(request.botId);
      } else if (explicitTaint === false) {
        core.taintedConversations.delete(convNum);
        await core.harness.commit(async (tx) => {
          const meta = await tx.doc(SigoBotMetaDoc, conversation.id);
          meta.tainted = false;
        }, BACKGROUND_CONTEXT);
      }
      const submission = await conversation.submit(
        {
          type: "input",
          content: request.content,
          requestId: request.operationId,
          ...(request.whenBusy !== undefined && { whenBusy: request.whenBusy }),
          ...(request.metadata !== undefined && {
            entry: { kind: "sigo.event", data: toJsonObject(request.metadata) },
          }),
        },
        BACKGROUND_CONTEXT,
      );

      let abortBoundary: EntryId | undefined;
      return {
        submissionId: String(submission.id),
        operationId: request.operationId,
        async wait(): Promise<BrainSubmissionOutcome> {
          const settled = await submission.wait(BACKGROUND_CONTEXT);
          if (settled.status === "done" && settled.type === "input") {
            const answerEntry = await conversation.commit(
              (tx) => tx.entry(AssistantEntry, settled.answer),
              BACKGROUND_CONTEXT,
            );
            const firstMessage = answerEntry?.model?.[0];
            return {
              status: "done",
              answerText: extractAssistantText(firstMessage),
              answerId: String(settled.answer),
            };
          }
          if (settled.status === "unanswered") {
            const detail =
              settled.detail === undefined
                ? undefined
                : typeof settled.detail === "string"
                  ? settled.detail
                  : JSON.stringify(settled.detail);
            let partialText: string | undefined;
            if (settled.reason === "aborted" && settled.entry !== undefined) {
              const failure = await conversation.commit(async (tx) => {
                const { runFailure } = await tx.doc(LiveDoc, conversation.id);
                if (runFailure?.inputs.includes(submission.id)) {
                  return { taskId: runFailure.taskId, first: runFailure.first };
                }
                return undefined;
              }, BACKGROUND_CONTEXT);
              if (failure) {
                // Retry attempts can leave older aborted entries in the same generation task.
                const query = { minEntryId: abortBoundary ?? failure.first ?? settled.entry };
                let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
                do {
                  const page = await conversation.entries(query, 32, cursor, BACKGROUND_CONTEXT);
                  const assistant = page.items.find(
                    (entry) =>
                      entry.id !== abortBoundary &&
                      entry.kind === AssistantEntry.kind &&
                      entry.byTaskId === failure.taskId,
                  )?.model?.[0];
                  if (assistant) {
                    if (assistant.role === "assistant" && assistant.stopReason === "aborted") {
                      partialText = extractAssistantText(assistant);
                    }
                    break;
                  }
                  cursor = page.next;
                } while (cursor);
              }
            }
            return {
              status: "unanswered",
              reason: settled.reason,
              ...(partialText !== undefined && { partialText }),
              ...(detail !== undefined && { detail }),
            };
          }
          return { status: "done", answerText: "" };
        },
        async abort(options?: { readonly queuedOnly?: boolean }): Promise<string> {
          const result = await submission.abort(BACKGROUND_CONTEXT);
          if (options?.queuedOnly || result !== "already_placed") return result;

          // Match the owning generation before signalling it; a late Stop cannot abort a newer run.
          let previous: TaskId | undefined;
          while (true) {
            const target = await conversation.commit(async (tx) => {
              const { run } = await tx.doc(LiveDoc, conversation.id);
              if (!run?.inputs.includes(submission.id)) return undefined;
              return { taskId: run.taskId, lastEntry: await tx.latestEntryId(conversation.id) };
            }, BACKGROUND_CONTEXT);
            if (!target || target.taskId === previous) return "settled";
            abortBoundary = target.lastEntry;
            if ((await core.harness.abortTask(target.taskId, BACKGROUND_CONTEXT)) === "marked") {
              return "aborted";
            }
            previous = target.taskId;
          }
        },
      };
    },

    async deliverSignal(request) {
      const inspection = await core.harness.inspect(BACKGROUND_CONTEXT);
      const match = inspection.tasks.find((item) => String(item.record.id) === request.taskId);
      if (!match) return "not_found";
      return core.harness.signal(
        match.record.id,
        SigoToolWakeSignal,
        request.signalKey,
        { payload: toJsonObject(request.payload) },
        BACKGROUND_CONTEXT,
      );
    },

    async compact(botId, instructions) {
      const conversation = await core.requireConversation(botId);
      const taskId = await conversation.compact(instructions, BACKGROUND_CONTEXT);
      const settled = await core.harness.waitForTask(taskId, BACKGROUND_CONTEXT);
      if (
        settled.state.outcome.status === "completed" &&
        settled.state.outcome.result.submissionId !== undefined
      ) {
        const sub = await core.harness.submission(
          settled.state.outcome.result.submissionId,
          BACKGROUND_CONTEXT,
        );
        if (sub) {
          await sub.wait(BACKGROUND_CONTEXT);
        }
      }

      const mirror =
        core.options.compactionMirror?.getLatest(botId) ?? core.lastMirrorByBot.get(botId);
      if (mirror) {
        await core.harness.commit(async (tx) => {
          const botRegistry = await tx.doc(SigoBotRegistryDoc);
          const entry = botRegistry.bots[botId];
          if (entry) {
            entry.compactionEpoch = mirror.compactionEpoch;
          }
        }, BACKGROUND_CONTEXT);
      }
      return mirror;
    },
  };
}
