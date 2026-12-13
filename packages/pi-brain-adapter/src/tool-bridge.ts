import type { JsonValue } from "@earendil-works/chord/json";
import { boundOutput, sanitizeOutput } from "@earendil-works/chord/output";
import {
  defineExtension,
  defineSignal,
  defineTool,
  type Extension,
  type JsonObject,
  type SignalToken,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { map, obj, unknown } from "@earendil-works/pi-schema";
import {
  type AnyBotToolDefinition,
  type BotToolContext,
  type BotToolPack,
  type BotToolResult,
  type BotToolWakeInfo,
  type CapabilityGate,
  computeToolOutputBudget,
  type ToolIdempotencyPort,
  toolInputJsonSchema,
} from "@sigo/bot-tooling";

/** Built-in Pi signal token carrying JSON wake payloads for parked Sigo Bot tools. */
export const SigoToolWakeSignal: SignalToken<{ payload: Record<string, unknown> }> = defineSignal({
  name: "sigo.tool-wake",
  version: 1,
  schema: obj({ payload: map(unknown()) }),
});

/** Metadata delivered when a CapabilityGate parks a tool call for DecisionCard approval. */
export interface GateDecisionParkedInfo {
  readonly botId: string;
  readonly taskId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly signalKey: string;
  readonly kind: string;
  readonly intentHash: string;
  readonly payload: Record<string, unknown>;
  readonly expiresAt?: number;
}

/** Callback invoked when a tool transitions into or out of a parked (`ToolPark`) state. */
export interface ToolBridgeCallbacks {
  resolveBotId(conversationId: number): string;
  isTainted(conversationId: number): boolean;
  markTainted(conversationId: number): Promise<void>;
  recordParked(info: {
    readonly botId: string;
    readonly taskId: string;
    readonly callId: string;
    readonly toolName: string;
    readonly signalKey: string;
    readonly until?: number;
  }): Promise<void>;
  onGateDecisionParked?(info: GateDecisionParkedInfo): Promise<void> | void;
  clearParked(taskId: string): Promise<void>;
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      out[key] = toJsonValue(item);
    }
    return out;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  return null;
}

function toJsonObject(value: Record<string, unknown>): JsonObject {
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    out[key] = toJsonValue(item);
  }
  return out;
}

function toRecord(value: JsonValue | undefined): Record<string, unknown> | undefined {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = item;
  }
  return out;
}

function formatBoundedToolResult(
  tool: AnyBotToolDefinition,
  result: BotToolResult,
): ToolExecutionResult {
  const budget = computeToolOutputBudget(tool.outputLimits);
  const sanitized = sanitizeOutput(result.text);
  const slice = boundOutput(sanitized, {
    maxBytes: budget.maxBytes,
    maxLines: budget.maxLines,
    retain: budget.retain,
  });

  const diagnostics: Array<{
    severity: "info" | "warn" | "error";
    message: string;
    code?: string;
  }> = [];
  if (slice.droppedBytes > 0 || slice.droppedLines > 0) {
    diagnostics.push({
      severity: "info",
      code: "output_truncated",
      message: `Tool output bounded (${slice.droppedBytes} bytes, ${slice.droppedLines} lines omitted).`,
    });
  }

  return {
    output: [{ type: "text", text: slice.text }],
    ...(result.isError !== undefined && { isError: result.isError }),
    ...(result.details !== undefined && { details: toJsonObject(result.details) }),
    ...(diagnostics.length > 0 && { diagnostics }),
    ...(result.control !== undefined && {
      control: {
        ...(result.control.terminate !== undefined && { terminate: result.control.terminate }),
        ...(result.control.handoff !== undefined && { handoff: result.control.handoff }),
      },
    }),
  };
}

function toPiToolRegistration(
  tool: AnyBotToolDefinition,
  options: {
    readonly capabilityGate?: CapabilityGate;
    readonly toolIdempotency?: ToolIdempotencyPort;
    readonly callbacks: ToolBridgeCallbacks;
  },
): ToolRegistration {
  const parameters = toolInputJsonSchema(tool);
  const budget = computeToolOutputBudget(tool.outputLimits);

  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters,
    ...(tool.replay !== undefined && { replay: tool.replay }),
    ...(tool.deferred === true && { deferred: true as const }),
    outputLimits: {
      maxBytes: budget.maxBytes,
      maxLines: budget.maxLines,
      retain: budget.retain,
    },
    async execute(
      args: unknown,
      api: ToolExecutionApi,
      context,
    ): Promise<ToolExecutionResult | ToolPark> {
      const botId = options.callbacks.resolveBotId(Number(api.conversationId));
      const taskId = String(api.taskId);
      const callId = api.callId;
      const tracksUncertainOutcome = tool.effect === "external_send" || tool.replay === "unsafe";

      // 1. Check (botId, piToolCallId) idempotency before executing side effects.
      const existing = options.toolIdempotency?.get(botId, callId);
      if (existing?.status === "committed" && existing.result !== undefined) {
        await options.callbacks.clearParked(taskId);
        return formatBoundedToolResult(tool, existing.result);
      }
      if (
        tracksUncertainOutcome &&
        (existing?.status === "in_flight" || existing?.status === "uncertain")
      ) {
        await options.callbacks.clearParked(taskId);
        return {
          output: [
            {
              type: "text",
              text: `External action "${tool.name}" (call ${callId}) was interrupted before its result was confirmed. Its outcome is uncertain and it was not retried automatically; ask the user to confirm whether it completed or should be retried.`,
            },
          ],
          isError: true,
          diagnostics: [
            {
              severity: "warn",
              code: "uncertain_external_outcome",
              message: `Tool "${tool.name}" was interrupted in flight; automatic retry blocked to avoid duplicate external side effects.`,
            },
          ],
          details: toJsonObject({
            uncertainOutcome: true,
            toolName: tool.name,
            callId,
          }),
        };
      }

      // 2. Determine wake payload if resuming from a ToolPark sleep.
      const checkpoint = toRecord(api.checkpoint);
      const parkedSignalKey =
        typeof checkpoint?.["__sigoSignalKey"] === "string"
          ? checkpoint["__sigoSignalKey"]
          : existing?.signalKey;

      let wake: BotToolWakeInfo | undefined;
      if (api.wake !== undefined) {
        if (api.wake.reason === "signal" && parkedSignalKey !== undefined) {
          const signalState = await api.readSignal(SigoToolWakeSignal, parkedSignalKey, context);
          if (signalState?.kind === "value") {
            wake = {
              reason: "signal",
              signalKey: parkedSignalKey,
              payload: signalState.value.payload,
            };
          } else {
            wake = { reason: "expired", signalKey: parkedSignalKey };
          }
        } else {
          wake = {
            reason: "expired",
            ...(parkedSignalKey !== undefined && { signalKey: parkedSignalKey }),
          };
        }
      }

      const userCheckpoint =
        checkpoint !== undefined
          ? Object.fromEntries(
              Object.entries(checkpoint).filter(([key]) => key !== "__sigoSignalKey"),
            )
          : undefined;

      // 3. Evaluate CapabilityGate on fresh invocations (woken calls already cleared or carry approval).
      const tainted = options.callbacks.isTainted(Number(api.conversationId));
      if (wake === undefined && options.capabilityGate) {
        const decision = options.capabilityGate.evaluate({
          botId,
          callId,
          tool,
          args,
          tainted,
        });
        if (decision.decision === "deny") {
          return {
            output: [
              { type: "text", text: `Blocked by policy (${decision.code}): ${decision.reason}` },
            ],
            isError: true,
            diagnostics: [{ severity: "warn", code: decision.code, message: decision.reason }],
          };
        }
        if (decision.decision === "park_for_decision") {
          const signalKey = `gate:${decision.intentHash}`;
          await options.callbacks.recordParked({
            botId,
            taskId,
            callId,
            toolName: tool.name,
            signalKey,
            ...(decision.expiresAt !== undefined && { until: decision.expiresAt }),
          });
          options.toolIdempotency?.recordParked({
            botId,
            piToolCallId: callId,
            toolName: tool.name,
            status: "parked",
            taskId,
            signalKey,
            updatedAt: api.now(),
          });
          await options.callbacks.onGateDecisionParked?.({
            botId,
            taskId,
            callId,
            toolName: tool.name,
            signalKey,
            kind: decision.kind,
            intentHash: decision.intentHash,
            payload: decision.payload,
            ...(decision.expiresAt !== undefined && { expiresAt: decision.expiresAt }),
          });
          return {
            kind: "sleep",
            signals: [SigoToolWakeSignal.key(signalKey)],
            ...(decision.expiresAt !== undefined && { until: decision.expiresAt }),
            checkpoint: toJsonObject({
              __sigoSignalKey: signalKey,
              gateKind: decision.kind,
              intentHash: decision.intentHash,
              payload: decision.payload,
            }),
          };
        }
      }

      const toolContext: BotToolContext = {
        botId,
        callId,
        taskId,
        tainted,
        ...(wake !== undefined && { wake }),
        ...(userCheckpoint !== undefined && { checkpoint: userCheckpoint }),
        now: () => api.now(),
      };

      if (tracksUncertainOutcome) {
        options.toolIdempotency?.recordInFlight?.({
          botId,
          piToolCallId: callId,
          toolName: tool.name,
          status: "in_flight",
          taskId,
          ...(parkedSignalKey !== undefined && { signalKey: parkedSignalKey }),
          updatedAt: api.now(),
        });
      }

      const outcome = await tool.execute(args, toolContext);

      if (outcome.kind === "park") {
        await options.callbacks.recordParked({
          botId,
          taskId,
          callId,
          toolName: tool.name,
          signalKey: outcome.signalKey,
          ...(outcome.until !== undefined && { until: outcome.until }),
        });
        options.toolIdempotency?.recordParked({
          botId,
          piToolCallId: callId,
          toolName: tool.name,
          status: "parked",
          taskId,
          signalKey: outcome.signalKey,
          updatedAt: api.now(),
        });
        return {
          kind: "sleep",
          signals: [SigoToolWakeSignal.key(outcome.signalKey)],
          ...(outcome.until !== undefined && { until: outcome.until }),
          checkpoint: toJsonObject({
            ...outcome.checkpoint,
            __sigoSignalKey: outcome.signalKey,
          }),
        };
      }

      if (outcome.tainted) {
        await options.callbacks.markTainted(Number(api.conversationId));
      }

      options.toolIdempotency?.recordCommitted({
        botId,
        piToolCallId: callId,
        toolName: tool.name,
        status: "committed",
        result: outcome,
        taskId,
        ...(parkedSignalKey !== undefined && { signalKey: parkedSignalKey }),
        updatedAt: api.now(),
      });
      await options.callbacks.clearParked(taskId);
      return formatBoundedToolResult(tool, outcome);
    },
    ...(tool.cancel !== undefined && {
      async cancel(args: unknown, api: ToolExecutionApi): Promise<void> {
        const botId = options.callbacks.resolveBotId(Number(api.conversationId));
        const taskId = String(api.taskId);
        const checkpoint = toRecord(api.checkpoint);
        await options.callbacks.clearParked(taskId);
        if (tool.cancel) {
          await tool.cancel(args, {
            botId,
            callId: api.callId,
            taskId,
            tainted: options.callbacks.isTainted(Number(api.conversationId)),
            ...(checkpoint !== undefined && { checkpoint }),
            now: () => api.now(),
          });
        }
      },
    }),
  });
}

/** Build Pi `Extension` bundles from Sigo `BotToolPack` definitions. */
export function buildToolPackExtensions(
  packs: readonly BotToolPack[],
  options: {
    readonly capabilityGate?: CapabilityGate;
    readonly toolIdempotency?: ToolIdempotencyPort;
    readonly callbacks: ToolBridgeCallbacks;
  },
): Extension[] {
  return packs.map((pack) =>
    defineExtension({
      name: `sigo.pack.${pack.name}`,
      namespace: {
        name: pack.name,
        description: pack.description,
        ...(pack.instructions !== undefined && { instructions: pack.instructions }),
      },
      tools: pack.tools.map((tool) => toPiToolRegistration(tool, options)),
    }),
  );
}
