import { z } from "zod";

import type { CliSubprocessEvent } from "./cli-subprocess-port.ts";

const textBlock = z.object({ type: z.literal("text"), text: z.string() });
const thinkingBlock = z.object({ type: z.literal("thinking") });
const toolBlock = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string() });
const toolResultBlock = z.object({ type: z.literal("tool_result"), tool_use_id: z.string() });
const messageContent = z.object({ id: z.string().optional(), content: z.array(z.unknown()) });
const blockIndex = z.number().int().nonnegative();
const partialEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message_start"), message: z.object({ id: z.string() }) }),
  z.object({
    type: z.literal("content_block_start"),
    index: blockIndex,
    content_block: z.discriminatedUnion("type", [textBlock, toolBlock, thinkingBlock]),
  }),
  z.object({
    type: z.literal("content_block_delta"),
    index: blockIndex,
    delta: z.object({ type: z.literal("text_delta"), text: z.string() }),
  }),
]);

type ClaudeOutput = Extract<
  CliSubprocessEvent,
  { kind: "thinking_started" | "text_delta" | "tool_started" | "tool_finished" }
>;

interface MessageProgress {
  readonly streamedText: Set<number>;
  completeBlockCount: number;
}

interface ClaudeStreamDecoder {
  takePartial(envelope: Record<string, unknown>): ClaudeOutput | undefined;
  takeAssistant(envelope: Record<string, unknown>): Iterable<ClaudeOutput>;
  takeUser(envelope: Record<string, unknown>): Iterable<ClaudeOutput>;
  finishTools(): Iterable<ClaudeOutput>;
}

/** Decode the JSON events of a single Claude invocation. */
export function createClaudeStreamDecoder(): ClaudeStreamDecoder {
  const messages = new Map<string, MessageProgress>();
  const openTools = new Map<string, string>();
  let activeMessageId: string | undefined;

  function progress(id: string): MessageProgress {
    const existing = messages.get(id);
    if (existing) return existing;
    const started = { streamedText: new Set<number>(), completeBlockCount: 0 };
    messages.set(id, started);
    return started;
  }

  function takePartial(envelope: Record<string, unknown>): ClaudeOutput | undefined {
    const event = partialEvent.safeParse(envelope["event"]);
    if (!event.success) return;
    if (event.data.type === "message_start") {
      activeMessageId = event.data.message.id;
      return;
    }
    // Current CLI versions also carry an explicit ID on every stream event.
    const id =
      typeof envelope["api_message_id"] === "string" ? envelope["api_message_id"] : activeMessageId;
    if (id === undefined) return;
    const { index } = event.data;
    let delta: string;
    if (event.data.type === "content_block_start") {
      const block = event.data.content_block;
      if (block.type === "tool_use") {
        if (openTools.has(block.id)) return;
        openTools.set(block.id, block.name);
        return { kind: "tool_started", id: block.id, name: block.name };
      }
      if (block.type === "thinking") return { kind: "thinking_started" };
      delta = block.text;
    } else {
      delta = event.data.delta.text;
    }
    if (delta.length === 0) return;
    progress(id).streamedText.add(index);
    return { kind: "text_delta", delta };
  }

  function* takeAssistant(envelope: Record<string, unknown>): Iterable<ClaudeOutput> {
    // Full assistant blocks follow their streamed copies in order. Even hidden blocks
    // advance the index. A response that has no stream events still supplies text here.
    if (typeof envelope["text"] === "string") {
      if (envelope["text"].length > 0) yield { kind: "text_delta", delta: envelope["text"] };
      return;
    }
    const message = messageContent.safeParse(envelope["message"]);
    if (!message.success) return;
    const state = message.data.id === undefined ? undefined : progress(message.data.id);
    const startIndex = state?.completeBlockCount ?? 0;
    if (state) state.completeBlockCount += message.data.content.length;
    for (const [offset, block] of message.data.content.entries()) {
      const text = textBlock.safeParse(block);
      if (
        text.success &&
        text.data.text.length > 0 &&
        !state?.streamedText.has(startIndex + offset)
      ) {
        yield { kind: "text_delta", delta: text.data.text };
      }
    }
  }

  function* takeUser(envelope: Record<string, unknown>): Iterable<ClaudeOutput> {
    const message = messageContent.safeParse(envelope["message"]);
    if (!message.success) return;
    for (const block of message.data.content) {
      const result = toolResultBlock.safeParse(block);
      if (!result.success) continue;
      const id = result.data.tool_use_id;
      const name = openTools.get(id);
      if (name === undefined) continue;
      openTools.delete(id);
      yield { kind: "tool_finished", id, name };
    }
  }

  return {
    takePartial,
    takeAssistant,
    takeUser,
    *finishTools(): Iterable<ClaudeOutput> {
      for (const [id, name] of openTools) yield { kind: "tool_finished", id, name };
      openTools.clear();
    },
  };
}
