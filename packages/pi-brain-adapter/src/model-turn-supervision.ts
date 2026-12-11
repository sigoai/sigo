import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

import {
  DEFAULT_CLI_TURN_DEADLINES,
  deadlineMessage,
  linkedAbort,
  nextWithin,
  TIMEOUT,
  type CliTurnDeadlines,
} from "./cli-turn-supervision.ts";

/** An API key or custom endpoint turn that Sigo stopped because it missed a deadline. */
export interface ModelTurnTimeoutReport {
  readonly botId: string;
  readonly provider: string;
  readonly modelId: string;
  readonly errorCode: "first_event_timeout" | "idle_timeout";
  readonly message: string;
  readonly finishedAt: number;
}

export interface ModelTurnSupervision {
  readonly deadlines?: CliTurnDeadlines | undefined;
  readonly onTimeout?: ((report: ModelTurnTimeoutReport) => void) | undefined;
}

/** Events that show the model is answering; `start` alone does not count. */
function isContentEvent(event: AssistantMessageEvent): boolean {
  return event.type !== "start";
}

/**
 * Wrap one HTTP model response stream with the same deadlines as coding plan turns (ADR-0057):
 * no first content event within `firstEventMs`, or silence longer than `idleMs`, aborts the request
 * and ends the response with an error, so every Bot turn reaches a terminal state.
 */
export function superviseModelStream(input: {
  readonly start: (signal: AbortSignal) => AssistantMessageEventStream;
  readonly signal: AbortSignal | undefined;
  readonly supervision: ModelTurnSupervision;
  readonly botId: string;
  readonly provider: string;
  readonly modelId: string;
  readonly api: AssistantMessage["api"];
}): AssistantMessageEventStream {
  const deadlines = input.supervision.deadlines ?? DEFAULT_CLI_TURN_DEADLINES;
  const controller = linkedAbort(input.signal);
  const inner = input.start(controller.signal);
  const outer = createAssistantMessageEventStream();

  void (async () => {
    const iterator = inner[Symbol.asyncIterator]();
    let answering = false;
    let partial: AssistantMessage | undefined;
    for (;;) {
      const waitMs = answering ? deadlines.idleMs : deadlines.firstEventMs;
      const step = await nextWithin(iterator, waitMs);
      if (step === TIMEOUT) {
        const errorCode = answering ? "idle_timeout" : "first_event_timeout";
        controller.abort();
        void iterator.return?.().catch(() => undefined);
        const message = deadlineMessage(errorCode, waitMs);
        const error: AssistantMessage = {
          role: "assistant",
          content: [],
          api: input.api,
          provider: input.provider,
          model: input.modelId,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          ...partial,
          stopReason: "error",
          errorMessage: message,
          timestamp: partial?.timestamp ?? Date.now(),
        };
        try {
          input.supervision.onTimeout?.({
            botId: input.botId,
            provider: input.provider,
            modelId: input.modelId,
            errorCode,
            message,
            finishedAt: Date.now(),
          });
        } catch {
          // Reporting is best-effort; it must not change how the turn ends.
        }
        outer.push({ type: "error", reason: "error", error });
        outer.end(error);
        return;
      }
      if (step.done) {
        outer.end(await inner.result());
        return;
      }
      const event = step.value;
      if ("partial" in event) partial = event.partial;
      if (isContentEvent(event)) answering = true;
      outer.push(event);
    }
  })();

  return outer;
}
