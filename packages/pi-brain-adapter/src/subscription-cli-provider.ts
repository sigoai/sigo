import type {
  Api,
  AssistantMessage,
  Model,
  SimpleStreamOptions,
  StreamOptions,
  ToolCall,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";

import { DISABLED_NATIVE_BRAIN_TOOLS, type CliBrainMessage } from "./cli-subprocess-types.ts";
import {
  ZERO_USAGE,
  cursorKey,
  extractTranscriptParts,
  hashMessages,
  toJsonObject,
  type CliSessionCursor,
  type CreateSubscriptionCliProviderOptions,
  type SubscriptionCliProviderController,
} from "./subscription-cli-shared.ts";

export type {
  CliActivity,
  CliQuotaExhaustedEvent,
  CliSessionCursor,
  CreateSubscriptionCliProviderOptions,
  SessionScopeResolver,
  SubscriptionCliProviderController,
} from "./subscription-cli-shared.ts";

/**
 * Wrap a personal subscription CLI (`Claude Agent SDK`, `codex app-server`, or `Antigravity ACP`)
 * behind `@earendil-works/pi-ai`'s `Provider` contract (ADR-0032):
 * - Disables built-in shell/file-write tools on the brain path and exposes ONLY Sigo's `BotToolPack`.
 * - Tracks an ephemeral `(botId, compactionEpoch) -> { cliSessionId, lastSyncedEntryId }` delta cursor.
 * - Re-seeds a fresh CLI session automatically on `compactionEpoch` advance, rewind/prefix divergence, or restart.
 */
export function createSubscriptionCliProvider(
  options: CreateSubscriptionCliProviderOptions,
): SubscriptionCliProviderController {
  // Ephemeral in-memory cursor map: intentionally discarded on Host daemon restart so CLI sessions re-seed cleanly.
  const cursors = new Map<string, CliSessionCursor>();

  async function closeStaleSessionsForBot(botId: string, keepEpoch?: number): Promise<void> {
    const toRemove: CliSessionCursor[] = [];
    for (const [key, cursor] of cursors.entries()) {
      if (cursor.botId !== botId) continue;
      if (keepEpoch !== undefined && cursor.compactionEpoch === keepEpoch) continue;
      cursors.delete(key);
      toRemove.push(cursor);
    }
    for (const stale of toRemove) {
      await options.subprocess.closeSession?.(stale.adapter, stale.cliSessionId).catch(() => {
        // Closing stale CLI sessions is best-effort cleanup.
      });
    }
  }

  const apiName = `sigo-${options.adapter}`;

  const models: Model<Api>[] = options.defaultModels.map((entry) => ({
    id: entry.id,
    name: entry.name,
    api: apiName,
    provider: options.adapter,
    baseUrl: `sigo-cli://${options.adapter}`,
    input: ["text"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: entry.contextWindow ?? 200_000,
    maxTokens: entry.maxTokens ?? 8_192,
  }));

  function runStream(
    model: Model<Api>,
    context: TranscriptContext,
    streamOptions?: StreamOptions | SimpleStreamOptions,
  ) {
    const eventStream = createAssistantMessageEventStream();
    const startedAt = Date.now();

    void (async () => {
      const scope = options.resolveSessionScope(streamOptions?.sessionId);
      const { systemPrompt, messages, tools } = extractTranscriptParts(context);
      const allowedToolNames = new Set(tools.map((t) => t.name));

      // Discard cursors from earlier compaction epochs for this Bot before checking current epoch.
      await closeStaleSessionsForBot(scope.botId, scope.compactionEpoch);

      const key = cursorKey(scope.botId, scope.compactionEpoch);
      const existing = cursors.get(key);

      let mode: "seed" | "delta" = "seed";
      let payloadMessages: readonly CliBrainMessage[] = messages;
      let resumeSessionId: string | undefined;
      let lastSyncedEntryId: string | undefined;

      if (existing && messages.length >= existing.syncedMessageCount) {
        const prefixSlice = messages.slice(0, existing.syncedMessageCount);
        const prefixHash = hashMessages(prefixSlice);
        if (prefixHash === existing.prefixHash) {
          mode = "delta";
          resumeSessionId = existing.cliSessionId;
          lastSyncedEntryId = existing.lastSyncedEntryId;
          payloadMessages = messages.slice(existing.syncedMessageCount);
        } else {
          // Transcript rewound or diverged within the epoch: discard stale CLI session and re-seed.
          cursors.delete(key);
          await options.subprocess
            .closeSession?.(existing.adapter, existing.cliSessionId)
            .catch(() => undefined);
        }
      } else if (existing) {
        // Transcript shrank (rewind/reset): discard stale CLI session and re-seed.
        cursors.delete(key);
        await options.subprocess
          .closeSession?.(existing.adapter, existing.cliSessionId)
          .catch(() => undefined);
      }

      const partial: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } },
        stopReason: "pending",
        timestamp: startedAt,
      };
      eventStream.push({ type: "start", partial });

      let activeSessionId = resumeSessionId;
      let textIndex: number | undefined;
      let accumulatedText = "";
      let sawToolCall = false;
      const activeTools = new Map<string, string>();

      try {
        for await (const evt of options.subprocess.invoke({
          adapter: options.adapter,
          mode,
          botId: scope.botId,
          compactionEpoch: scope.compactionEpoch,
          modelId: scope.cliModel?.modelId ?? model.id,
          ...(scope.cliModel?.effort !== undefined && { effort: scope.cliModel.effort }),
          ...(resumeSessionId !== undefined && { cliSessionId: resumeSessionId }),
          ...(lastSyncedEntryId !== undefined && { lastSyncedEntryId }),
          ...(mode === "seed" && { systemPrompt }),
          messages: payloadMessages,
          tools,
          disabledNativeTools: DISABLED_NATIVE_BRAIN_TOOLS,
          ...(options.mcpBridgeSocketPath !== undefined && {
            mcpBridgeSocketPath: options.mcpBridgeSocketPath,
          }),
          ...(options.executeBridgeTool !== undefined && {
            executeTool: options.executeBridgeTool,
          }),
          ...(streamOptions?.signal !== undefined && { signal: streamOptions.signal }),
        })) {
          if (evt.kind === "session") {
            activeSessionId = evt.cliSessionId;
            continue;
          }

          if (evt.kind === "text_delta") {
            if (textIndex === undefined) {
              textIndex = partial.content.length;
              partial.content.push({ type: "text", text: "" });
              eventStream.push({ type: "text_start", contentIndex: textIndex, partial });
            }
            accumulatedText += evt.delta;
            const block = partial.content[textIndex];
            if (block && block.type === "text") {
              block.text = accumulatedText;
            }
            eventStream.push({
              type: "text_delta",
              contentIndex: textIndex,
              delta: evt.delta,
              partial,
            });
            continue;
          }

          if (evt.kind === "thinking_started") {
            options.onActivity?.(scope.botId, { kind: "thinking" });
            continue;
          }

          // Claude owns the MCP tool call. Surface its activity without asking Pi to execute it.
          if (evt.kind === "tool_started") {
            const name = evt.name.replace(/^mcp__sigo__/, "");
            activeTools.set(evt.id, name);
            options.onActivity?.(scope.botId, {
              kind: "tool",
              callId: evt.id,
              name,
              status: "running",
            });
            continue;
          }
          if (evt.kind === "tool_finished") {
            const name = activeTools.get(evt.id);
            if (name !== undefined) {
              activeTools.delete(evt.id);
              options.onActivity?.(scope.botId, {
                kind: "tool",
                callId: evt.id,
                name,
                status: "done",
              });
            }
            continue;
          }

          if (evt.kind === "tool_call") {
            // Hard safety fence (ADR-0032): block any tool not explicitly declared in Sigo's BotToolPack.
            if (!allowedToolNames.has(evt.name)) {
              const errorMessage: AssistantMessage = {
                ...partial,
                stopReason: "error",
                errorMessage: `Disallowed native tool "${evt.name}" blocked on Bot brain path (ADR-0032).`,
              };
              eventStream.push({ type: "error", reason: "error", error: errorMessage });
              eventStream.end(errorMessage);
              return;
            }

            if (textIndex !== undefined) {
              eventStream.push({
                type: "text_end",
                contentIndex: textIndex,
                content: accumulatedText,
                partial,
              });
              textIndex = undefined;
            }

            const callIndex = partial.content.length;
            const toolCall: ToolCall = {
              type: "toolCall",
              id: evt.id,
              name: evt.name,
              arguments: toJsonObject(evt.arguments),
            };
            partial.content.push(toolCall);
            sawToolCall = true;
            eventStream.push({ type: "toolcall_start", contentIndex: callIndex, partial });
            eventStream.push({ type: "toolcall_end", contentIndex: callIndex, toolCall, partial });
            continue;
          }

          if (evt.kind === "error") {
            if (evt.code === "quota_exhausted") {
              options.onQuotaExhausted?.({
                provider: options.adapter,
                modelId: model.id,
                botId: scope.botId,
                message: evt.message,
                ...(evt.resetsAt !== undefined && { resetsAt: evt.resetsAt }),
              });
            }
            // Do not advance delta cursor on failed/aborted turn.
            const reason = evt.code === "aborted" ? "aborted" : "error";
            const errorMessage: AssistantMessage = {
              ...partial,
              stopReason: reason,
              errorMessage: evt.message,
            };
            eventStream.push({ type: "error", reason, error: errorMessage });
            eventStream.end(errorMessage);
            return;
          }

          if (evt.kind === "done") {
            if (evt.cliSessionId) {
              activeSessionId = evt.cliSessionId;
            }
            if (textIndex !== undefined) {
              eventStream.push({
                type: "text_end",
                contentIndex: textIndex,
                content: accumulatedText,
                partial,
              });
              textIndex = undefined;
            }
            if (evt.usage) {
              partial.usage = {
                input: evt.usage.input,
                output: evt.usage.output,
                cacheRead: evt.usage.cacheRead ?? 0,
                cacheWrite: evt.usage.cacheWrite ?? 0,
                totalTokens:
                  evt.usage.input +
                  evt.usage.output +
                  (evt.usage.cacheRead ?? 0) +
                  (evt.usage.cacheWrite ?? 0),
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              };
            }
            const stopReason = sawToolCall ? "toolUse" : evt.stopReason;
            partial.stopReason = stopReason;

            // Advance ephemeral delta cursor to include the assistant response that pi-durable is about to append.
            if (activeSessionId) {
              const projectedMessages: CliBrainMessage[] = [
                ...messages,
                {
                  entryId: `assistant_${messages.length}_${startedAt}`,
                  role: "assistant",
                  text: accumulatedText,
                },
              ];
              const lastEntry = projectedMessages[projectedMessages.length - 1];
              cursors.set(key, {
                botId: scope.botId,
                compactionEpoch: scope.compactionEpoch,
                adapter: options.adapter,
                cliSessionId: activeSessionId,
                lastSyncedEntryId: lastEntry?.entryId ?? "entry_0",
                syncedMessageCount: projectedMessages.length,
                prefixHash: hashMessages(projectedMessages),
              });
            }

            eventStream.push({ type: "done", reason: stopReason, message: partial });
            eventStream.end(partial);
            return;
          }
        }

        // Stream ended without explicit done event.
        if (textIndex !== undefined) {
          eventStream.push({
            type: "text_end",
            contentIndex: textIndex,
            content: accumulatedText,
            partial,
          });
        }
        const finalReason = sawToolCall ? "toolUse" : "stop";
        partial.stopReason = finalReason;
        eventStream.push({ type: "done", reason: finalReason, message: partial });
        eventStream.end(partial);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const aborted = streamOptions?.signal?.aborted === true;
        const reason = aborted ? "aborted" : "error";
        const errorMessage: AssistantMessage = {
          ...partial,
          stopReason: reason,
          errorMessage: message,
        };
        eventStream.push({ type: "error", reason, error: errorMessage });
        eventStream.end(errorMessage);
      } finally {
        for (const [callId, name] of activeTools) {
          options.onActivity?.(scope.botId, { kind: "tool", callId, name, status: "done" });
        }
      }
    })();

    return eventStream;
  }

  const provider = createProvider({
    id: options.adapter,
    name: options.adapter,
    auth: {
      apiKey: {
        name: `${options.adapter} subscription`,
        async resolve() {
          return { auth: { apiKey: "subscription-local" }, source: options.adapter };
        },
      },
    },
    models,
    api: {
      stream: (model, context, opts) => runStream(model, context, opts),
      streamSimple: (model, context, opts) => runStream(model, context, opts),
    },
  });

  return {
    provider,
    listCursors(): readonly CliSessionCursor[] {
      return Array.from(cursors.values());
    },
    invalidateBot: closeStaleSessionsForBot,
    clearAll(): void {
      cursors.clear();
    },
  };
}
