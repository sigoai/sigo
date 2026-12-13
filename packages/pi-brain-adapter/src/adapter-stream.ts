// Live bot stream and reply reads for the Pi brain adapter.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { LiveDoc } from "@earendil-works/pi-durable";
import type { BrainStreamEvent } from "@sigo/bot-tooling";

import type { AdapterCore } from "./adapter-core.ts";
import { extractLiveInputs, extractLiveTools, extractPartialLiveText } from "./adapter-utils.ts";

export interface StreamApi {
  subscribeBotStream(
    botId: string,
    listener: (event: BrainStreamEvent) => void,
  ): Promise<() => Promise<void>>;
  readLiveReply(botId: string, operationId: string): Promise<string | undefined>;
}

export function createStreamApi(core: AdapterCore): StreamApi {
  return {
    async subscribeBotStream(botId, listener) {
      const conversation = await core.requireConversation(botId);
      const watch = await conversation.watch(BACKGROUND_CONTEXT);
      let lastPartial = extractPartialLiveText(watch.value.docs["pi.live"]?.["generation"]);
      let inputs = extractLiveInputs(watch.value.docs["pi.live"]?.["run"]);
      let ownerSubmissionId = inputs[0];
      let replyAttempt = 0;
      const lastToolStatus = new Map<string, string>();
      for (const tool of extractLiveTools(watch.value.docs)) {
        lastToolStatus.set(tool.callId, tool.status);
      }

      watch.start(async (call) => {
        if (call.kind !== "value") return;
        const live = call.value.docs["pi.live"];
        const submissionIds = extractLiveInputs(live?.["run"]);
        const owner = submissionIds[0];
        if (owner !== ownerSubmissionId) {
          ownerSubmissionId = owner;
          lastPartial = undefined;
          lastToolStatus.clear();
        }
        const inputsChanged =
          inputs.length !== submissionIds.length ||
          inputs.some((id, index) => id !== submissionIds[index]);
        inputs = submissionIds;
        if (!owner) return;
        if (inputsChanged) {
          listener({ kind: "generation_inputs", botId, ownerSubmissionId: owner, submissionIds });
        }
        const partial = extractPartialLiveText(live?.["generation"]);
        if (
          partial &&
          (partial.attempt !== lastPartial?.attempt || partial.text !== lastPartial.text)
        ) {
          if (partial.attempt !== lastPartial?.attempt) replyAttempt += 1;
          listener({
            kind: "partial",
            botId,
            ownerSubmissionId: owner,
            partId: "reply",
            text: partial.text,
            attempt: replyAttempt,
          });
        }
        if (
          partial?.thinking &&
          (!lastPartial?.thinking || partial.attempt !== lastPartial.attempt)
        ) {
          listener({ kind: "thinking", botId, ownerSubmissionId: owner });
        }
        lastPartial = partial;
        const tools = extractLiveTools(call.value.docs);
        for (const tool of tools) {
          if (lastToolStatus.get(tool.callId) !== tool.status) {
            lastToolStatus.set(tool.callId, tool.status);
            listener({
              kind: "tool",
              botId,
              ownerSubmissionId: owner,
              callId: tool.callId,
              name: tool.name,
              status: tool.status,
            });
          }
        }
      });

      const stopCliActivity = core.registryBinding.subscribeCliActivity(botId, (activity) => {
        listener({ botId, ...activity, ...(ownerSubmissionId && { ownerSubmissionId }) });
      });
      return async () => {
        stopCliActivity();
        await watch.stop();
      };
    },

    async readLiveReply(botId, operationId) {
      const conversationId = core.botToConversationId.get(botId);
      if (conversationId === undefined) return undefined;
      const live = await core.harness.snapshot(LiveDoc, conversationId, BACKGROUND_CONTEXT);
      const firstInputId = live?.run?.inputs[0];
      const partial = extractPartialLiveText(live?.generation);
      if (firstInputId === undefined || !partial?.text) return undefined;

      // The first input owns the reply. Additional inputs can steer the same Pi run.
      const submission = await core.harness.submission(firstInputId, BACKGROUND_CONTEXT);
      const record = await submission?.status(BACKGROUND_CONTEXT);
      return record?.requestId === operationId ? partial.text : undefined;
    },
  };
}
