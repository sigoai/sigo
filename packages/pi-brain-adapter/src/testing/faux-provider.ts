import type { JsonValue } from "@earendil-works/chord/json";
import type { Message, Models, TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  type FauxContentBlock,
  fauxProvider,
  type FauxResponseStep,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai/utils/text";
import type { BrainModelRef } from "@sigo/bot-tooling";

const providerModels = new WeakMap<FauxBrainProviderHandle, Models>();

/** Resolve the `pi-ai` `Models` instance registered for a `FauxBrainProviderHandle`. */
export function resolveFauxModels(handle: FauxBrainProviderHandle): Models {
  const models = providerModels.get(handle);
  if (!models) {
    throw new Error("Invalid FauxBrainProviderHandle: create it via createFauxBrainProvider().");
  }
  return models;
}

/** Simplified recorded message snapshot exposed by `FauxBrainProviderHandle` (Pi-free). */
export interface FauxRecordedMessage {
  readonly role: "user" | "assistant" | "toolResult" | "system";
  readonly text: string;
  readonly toolName?: string;
  readonly toolCallId?: string;
}

/** Recorded provider invocation snapshot for deterministic verification without importing `@earendil-works/*`. */
export interface FauxRecordedRequest {
  readonly callIndex: number;
  readonly systemPrompt: string;
  readonly messages: readonly FauxRecordedMessage[];
  readonly toolNames: readonly string[];
}

/** Static deterministic response step emitted by the faux brain provider. */
export type FauxBrainStaticStep =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_call";
      readonly id?: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
      readonly text?: string;
    };

/** Scripted or dynamic response step for the deterministic faux brain provider. */
export type FauxBrainStep =
  | FauxBrainStaticStep
  | {
      readonly kind: "fn";
      readonly respond: (
        request: FauxRecordedRequest,
      ) => FauxBrainStaticStep | Promise<FauxBrainStaticStep>;
    };

/** Options for creating a deterministic Pi-free faux brain provider handle. */
export interface CreateFauxBrainProviderOptions {
  readonly provider?: string;
  readonly modelId?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  /** Optional fallback responder used whenever no scripted steps remain queued. */
  readonly defaultResponder?: (
    request: FauxRecordedRequest,
  ) => FauxBrainStaticStep | Promise<FauxBrainStaticStep>;
  /** Optional simulated streaming rate in tokens/sec for faux responses. */
  readonly tokensPerSecond?: number;
}

/** Public Pi-free handle for scripting deterministic brain turns in tests. */
export interface FauxBrainProviderHandle {
  readonly modelRef: BrainModelRef;
  readonly callCount: number;
  readonly recordedRequests: readonly FauxRecordedRequest[];
  queueResponses(steps: readonly FauxBrainStep[]): void;
  setResponses(steps: readonly FauxBrainStep[]): void;
}

function summarizeMessage(message: Message): FauxRecordedMessage {
  if (message.role === "system") {
    return { role: "system", text: getSystemMessageText(message) };
  }
  if (message.role === "user") {
    return { role: "user", text: contentText(message.content) };
  }
  if (message.role === "toolResult") {
    return {
      role: "toolResult",
      text: contentText(message.content),
      toolName: message.toolName,
      toolCallId: message.toolCallId,
    };
  }
  const textParts = message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
  return { role: "assistant", text: textParts.join("\n") };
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
    const out: Record<string, JsonValue> = {};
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

function toJsonArgs(args: Record<string, unknown>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(args)) {
    if (item === undefined) continue;
    out[key] = toJsonValue(item);
  }
  return out;
}

function snapshotContext(context: TranscriptContext, callIndex: number): FauxRecordedRequest {
  const systemParts: string[] = [];
  const recordedMessages: FauxRecordedMessage[] = [];
  const activeTools = new Set<string>();
  for (const message of context.messages) {
    if (message.role === "system") {
      systemParts.push(getSystemMessageText(message));
      for (const tool of message.toolsAdded ?? []) {
        activeTools.add(tool.name);
      }
      for (const ref of message.toolsRemoved ?? []) {
        activeTools.delete(ref.name);
      }
    } else {
      recordedMessages.push(summarizeMessage(message));
    }
  }
  return {
    callIndex,
    systemPrompt: systemParts.join("\n\n"),
    messages: recordedMessages,
    toolNames: Array.from(activeTools),
  };
}

function materializeStaticStep(step: FauxBrainStaticStep) {
  if (step.kind === "text") {
    return fauxAssistantMessage(step.text);
  }
  const blocks: FauxContentBlock[] = [];
  if (step.text !== undefined && step.text.length > 0) {
    blocks.push(fauxText(step.text));
  }
  blocks.push(
    fauxToolCall(step.name, toJsonArgs(step.args), {
      ...(step.id !== undefined && { id: step.id }),
    }),
  );
  return fauxAssistantMessage(blocks, { stopReason: "toolUse" });
}

/**
 * Create a deterministic `faux` provider backed by `@earendil-works/pi-ai/providers/faux`.
 * Exposes only Pi-free Sigo types so tests and downstream packages respect ADR-0031 quarantine.
 */
export function createFauxBrainProvider(
  options: CreateFauxBrainProviderOptions = {},
): FauxBrainProviderHandle {
  const providerName = options.provider ?? "sigo-faux";
  const modelId = options.modelId ?? "faux-brain-1";
  const faux = fauxProvider({
    provider: providerName,
    ...(options.tokensPerSecond !== undefined && { tokensPerSecond: options.tokensPerSecond }),
    models: [
      {
        id: modelId,
        name: modelId,
        contextWindow: options.contextWindow ?? 128_000,
        maxTokens: options.maxTokens ?? 4_096,
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const recordedRequests: FauxRecordedRequest[] = [];
  const scriptedQueue: FauxBrainStep[] = [];
  const defaultResponder = options.defaultResponder;

  function makeFallbackStep(): FauxResponseStep {
    return async (context, _options, state) => {
      const snapshot = snapshotContext(context, state.callCount);
      recordedRequests.push(snapshot);
      const next = scriptedQueue.shift();
      try {
        if (next) {
          const resolved = next.kind === "fn" ? await next.respond(snapshot) : next;
          return materializeStaticStep(resolved);
        }
        if (defaultResponder) {
          const resolved = await defaultResponder(snapshot);
          return materializeStaticStep(resolved);
        }
        return fauxAssistantMessage("");
      } finally {
        if (scriptedQueue.length > 0 || defaultResponder) {
          faux.appendResponses([makeFallbackStep()]);
        }
      }
    };
  }

  function primeIfNeeded(): void {
    if (faux.getPendingResponseCount() === 0 && (scriptedQueue.length > 0 || defaultResponder)) {
      faux.appendResponses([makeFallbackStep()]);
    }
  }

  if (defaultResponder) {
    primeIfNeeded();
  }

  const handle: FauxBrainProviderHandle = {
    modelRef: { provider: providerName, modelId },
    get callCount(): number {
      return faux.state.callCount;
    },
    get recordedRequests(): readonly FauxRecordedRequest[] {
      return recordedRequests;
    },
    queueResponses(steps: readonly FauxBrainStep[]): void {
      scriptedQueue.push(...steps);
      primeIfNeeded();
    },
    setResponses(steps: readonly FauxBrainStep[]): void {
      scriptedQueue.length = 0;
      scriptedQueue.push(...steps);
      faux.setResponses(scriptedQueue.length > 0 || defaultResponder ? [makeFallbackStep()] : []);
    },
  };
  providerModels.set(handle, models);
  return handle;
}
