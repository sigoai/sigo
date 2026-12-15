// Shared types, JSON helpers, and transcript extraction for the subscription CLI provider.
import { createHash } from "node:crypto";

import type {
  JsonObject,
  JsonValue,
  Message,
  Tool,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai/utils/text";

import type { CliMcpToolExecutor } from "./cli-mcp-bridge.ts";
import type {
  CliBrainMessage,
  CliBrainToolDefinition,
  CliSubprocessPort,
  SubscriptionCliAdapterKind,
} from "./cli-subprocess-types.ts";

/** Ephemeral in-memory cursor tracking incremental CLI delta delivery within one `(botId, compactionEpoch)`. */
export interface CliSessionCursor {
  readonly botId: string;
  readonly compactionEpoch: number;
  readonly adapter: SubscriptionCliAdapterKind;
  readonly cliSessionId: string;
  readonly lastSyncedEntryId: string;
  readonly syncedMessageCount: number;
  readonly prefixHash: string;
}

/** Callback resolving a `pi-durable` provider `sessionId` to its Sigo `(botId, compactionEpoch)`. */
export type SessionScopeResolver = (sessionId: string | undefined) => {
  readonly botId: string;
  readonly compactionEpoch: number;
  /** The coding plan model and thinking level the Bot's model resolution chose; absent runs the Pi model. */
  readonly cliModel?: CliModelChoice | undefined;
};

/** What a coding plan runs for a Bot: Pi only knows the plan's `default` model (see `createPiBrainAdapter`). */
export interface CliModelChoice {
  readonly modelId: string;
  readonly effort?: string | undefined;
}

/** Quota exhaustion event emitted when a subscription CLI hits a rolling cap. */
export interface CliQuotaExhaustedEvent {
  readonly provider: SubscriptionCliAdapterKind;
  readonly modelId: string;
  readonly botId: string;
  readonly message: string;
  readonly resetsAt?: number | undefined;
}

/** Activity metadata from the coding plan CLI. */
export type CliActivity =
  | { readonly kind: "thinking" }
  | {
      readonly kind: "tool";
      readonly callId: string;
      readonly name: string;
      readonly status: "running" | "done";
    };

export interface CreateSubscriptionCliProviderOptions {
  readonly adapter: SubscriptionCliAdapterKind;
  readonly subprocess: CliSubprocessPort;
  readonly defaultModels: readonly {
    readonly id: string;
    readonly name: string;
    readonly contextWindow?: number | undefined;
    readonly maxTokens?: number | undefined;
  }[];
  readonly resolveSessionScope: SessionScopeResolver;
  readonly executeBridgeTool?: CliMcpToolExecutor | undefined;
  readonly mcpBridgeSocketPath?: string | undefined;
  readonly onQuotaExhausted?: ((event: CliQuotaExhaustedEvent) => void) | undefined;
  readonly onActivity?: ((botId: string, event: CliActivity) => void) | undefined;
}

export interface SubscriptionCliProviderController {
  readonly provider: Provider;
  listCursors(): readonly CliSessionCursor[];
  invalidateBot(botId: string, keepEpoch?: number): Promise<void>;
  clearAll(): void;
}

export const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map((item) => toJsonValue(item));
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = toJsonValue(v);
    }
    return out;
  }
  return null;
}

export function toJsonObject(value: Record<string, unknown>): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    out[k] = toJsonValue(v);
  }
  return out;
}

export function hashMessages(messages: readonly CliBrainMessage[]): string {
  const hash = createHash("sha256");
  for (const msg of messages) {
    hash.update(
      `${msg.role}|${msg.toolCallId ?? ""}|${msg.toolName ?? ""}|${msg.isError ? "1" : "0"}|${msg.text}\n`,
    );
  }
  return hash.digest("hex");
}

export function extractTranscriptParts(context: TranscriptContext): {
  readonly systemPrompt: string;
  readonly messages: readonly CliBrainMessage[];
  readonly tools: readonly CliBrainToolDefinition[];
} {
  const systemParts: string[] = [];
  const toolMap = new Map<string, Tool>();
  const messages: CliBrainMessage[] = [];

  for (let i = 0; i < context.messages.length; i += 1) {
    const message: Message | undefined = context.messages[i];
    if (!message) continue;
    if (message.role === "system") {
      const text = getSystemMessageText(message).trim();
      if (text.length > 0) systemParts.push(text);
      for (const tool of message.toolsAdded ?? []) {
        toolMap.set(tool.name, tool);
      }
      for (const removed of message.toolsRemoved ?? []) {
        toolMap.delete(removed.name);
      }
      continue;
    }

    const entryId = `entry_${messages.length}_${message.timestamp}`;
    if (message.role === "user") {
      messages.push({
        entryId,
        role: "user",
        text: contentText(message.content),
      });
    } else if (message.role === "toolResult") {
      messages.push({
        entryId,
        role: "toolResult",
        text: contentText(message.content),
        toolName: message.toolName,
        toolCallId: message.toolCallId,
        isError: message.isError,
      });
    } else {
      const text = message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n");
      messages.push({
        entryId,
        role: "assistant",
        text,
      });
    }
  }

  const tools: CliBrainToolDefinition[] = Array.from(toolMap.values()).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters:
      tool.parameters && typeof tool.parameters === "object"
        ? Object.fromEntries(Object.entries(tool.parameters))
        : { type: "object", properties: {} },
  }));

  return {
    systemPrompt: systemParts.join("\n\n"),
    messages,
    tools,
  };
}

export function cursorKey(botId: string, compactionEpoch: number): string {
  return `${botId}::${compactionEpoch}`;
}
