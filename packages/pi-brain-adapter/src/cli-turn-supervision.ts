import type {
  CliSubprocessErrorCode,
  CliSubprocessEvent,
  CliSubprocessPort,
  CliSubprocessRequest,
  SubscriptionCliAdapterKind,
} from "./cli-subprocess-port.ts";

/** How one coding plan subprocess turn ended, reported once per `invoke`. */
export interface CliTurnReport {
  readonly botId: string;
  readonly adapter: SubscriptionCliAdapterKind;
  readonly modelId: string;
  readonly outcome: "done" | "error";
  readonly errorCode?: CliSubprocessErrorCode | undefined;
  readonly message?: string | undefined;
  readonly executable?: string | undefined;
  readonly exitCode?: number | undefined;
  readonly stderrTail?: readonly string[] | undefined;
  /** Milliseconds from launch to the first event that carried content. */
  readonly firstEventLatencyMs?: number | undefined;
  readonly durationMs: number;
  readonly finishedAt: number;
}

export interface CliTurnDeadlines {
  /** Longest wait for the first content event; covers a coding agent's cold start. */
  readonly firstEventMs: number;
  /** Longest silence between events once the answer started; covers long tool calls. */
  readonly idleMs: number;
}

/** Default deadlines (ADR-0057): a cold `codex`/`claude` start plus a long tool call fit inside them. */
export const DEFAULT_CLI_TURN_DEADLINES: CliTurnDeadlines = {
  firstEventMs: 120_000,
  idleMs: 600_000,
};

export interface SuperviseCliTurnsOptions {
  readonly deadlines?: CliTurnDeadlines | undefined;
  readonly onTurnReport?: ((report: CliTurnReport) => void) | undefined;
  readonly now?: (() => number) | undefined;
}

export const TIMEOUT: unique symbol = Symbol("timeout");

export function linkedAbort(parent: AbortSignal | undefined): AbortController {
  const controller = new AbortController();
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener("abort", () => controller.abort(parent.reason), { once: true });
  return controller;
}

export function nextWithin<T>(
  iterator: AsyncIterator<T>,
  ms: number,
): Promise<IteratorResult<T> | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), ms);
  });
  return Promise.race([iterator.next(), timeout]).finally(() => clearTimeout(timer));
}

/** Events that show the agent is answering; `session`, `spawned`, and `error` do not count. */
function isContentEvent(event: CliSubprocessEvent): boolean {
  return (
    event.kind === "text_delta" ||
    event.kind === "thinking_started" ||
    event.kind === "tool_started" ||
    event.kind === "tool_finished" ||
    event.kind === "tool_call" ||
    event.kind === "done"
  );
}

export function deadlineMessage(code: "first_event_timeout" | "idle_timeout", ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return code === "first_event_timeout"
    ? `No first reply within ${seconds}s, so Sigo stopped the agent.`
    : `No output for ${seconds}s, so Sigo stopped the agent.`;
}

/**
 * Wrap a coding plan subprocess port so every turn ends (ADR-0057): a turn with no first content
 * event, or one that goes silent mid-answer, is stopped (its subprocess is aborted) and ends with a
 * typed `first_event_timeout` / `idle_timeout` error. Each turn also yields one `CliTurnReport`.
 */
export function superviseCliTurns(
  port: CliSubprocessPort,
  options: SuperviseCliTurnsOptions = {},
): CliSubprocessPort {
  const deadlines = options.deadlines ?? DEFAULT_CLI_TURN_DEADLINES;
  const now = options.now ?? (() => Date.now());

  async function* invoke(request: CliSubprocessRequest): AsyncIterable<CliSubprocessEvent> {
    const controller = linkedAbort(request.signal);
    const startedAt = now();
    let executable: string | undefined;
    let firstEventLatencyMs: number | undefined;
    let report: Omit<CliTurnReport, "durationMs" | "finishedAt" | "botId" | "adapter" | "modelId"> =
      { outcome: "done" };
    const iterator = port.invoke({ ...request, signal: controller.signal })[Symbol.asyncIterator]();
    try {
      for (;;) {
        const waitMs =
          firstEventLatencyMs === undefined ? deadlines.firstEventMs : deadlines.idleMs;
        const step = await nextWithin(iterator, waitMs);
        if (step === TIMEOUT) {
          const code = firstEventLatencyMs === undefined ? "first_event_timeout" : "idle_timeout";
          controller.abort();
          // The wrapped generator finishes once its process is gone; never wait on it here.
          void iterator.return?.().catch(() => undefined);
          const message = deadlineMessage(code, waitMs);
          report = { outcome: "error", errorCode: code, message };
          yield { kind: "error", code, message };
          return;
        }
        if (step.done) return;
        const event = step.value;
        if (event.kind === "spawned") {
          executable = event.executable;
        } else if (isContentEvent(event) && firstEventLatencyMs === undefined) {
          firstEventLatencyMs = now() - startedAt;
        }
        if (event.kind === "error") {
          report = {
            outcome: "error",
            errorCode: event.code,
            message: event.message,
            ...(event.exitCode !== undefined && { exitCode: event.exitCode }),
            ...(event.stderrTail !== undefined && { stderrTail: event.stderrTail }),
          };
        }
        yield event;
      }
    } finally {
      const finishedAt = now();
      try {
        options.onTurnReport?.({
          botId: request.botId,
          adapter: request.adapter,
          modelId: request.modelId,
          ...report,
          ...(executable !== undefined && { executable }),
          ...(firstEventLatencyMs !== undefined && { firstEventLatencyMs }),
          durationMs: finishedAt - startedAt,
          finishedAt,
        });
      } catch {
        // Reporting is best-effort; it must not change how the turn ends.
      }
    }
  }

  return {
    invoke,
    ...(port.closeSession !== undefined && {
      closeSession: port.closeSession.bind(port),
    }),
  };
}
