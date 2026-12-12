import { z } from "zod";

import type { CliSubprocessEvent } from "./cli-subprocess-port.ts";

const textBlock = z.object({ type: z.literal("text"), text: z.string() });
const toolBlock = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string() });
const toolResultBlock = z.object({ type: z.literal("tool_result"), tool_use_id: z.string() });
const messageContent = z.object({ id: z.string().optional(), content: z.array(z.unknown()) });
const userContent = messageContent.extend({ content: z.union([z.string(), z.array(z.unknown())]) });
const blockIndex = z.number().int().nonnegative();
const eventType = z.looseObject({ type: z.string() });
const messageStart = z.object({ message: z.object({ id: z.string() }) });
const blockStart = z.object({ index: blockIndex, content_block: eventType });
const blockDelta = z.object({ index: blockIndex, delta: eventType });
const textDelta = z.object({ text: z.string() });

export class InvalidClaudeOutput extends Error {}

type ClaudeOutput = Extract<
  CliSubprocessEvent,
  { kind: "thinking_started" | "text_delta" | "tool_started" | "tool_finished" }
>;

interface MessageProgress {
  readonly streamedText: Map<number, string>;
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
    const started = { streamedText: new Map<number, string>(), completeBlockCount: 0 };
    messages.set(id, started);
    return started;
  }

  function takePartial(envelope: Record<string, unknown>): ClaudeOutput | undefined {
    const wire = envelope["event"];
    const { type } = eventType.parse(wire);
    if (type === "message_start") {
      activeMessageId = messageStart.parse(wire).message.id;
      return;
    }
    // Current CLI versions also carry an explicit ID on every stream event.
    const id =
      typeof envelope["api_message_id"] === "string" ? envelope["api_message_id"] : activeMessageId;

    if (type === "content_block_start") {
      const { index, content_block } = blockStart.parse(wire);
      if (content_block.type === "tool_use") {
        const tool = toolBlock.parse(content_block);
        if (openTools.has(tool.id)) return;
        openTools.set(tool.id, tool.name);
        return { kind: "tool_started", id: tool.id, name: tool.name };
      }
      if (content_block.type === "thinking") return { kind: "thinking_started" };
      if (content_block.type === "text")
        return appendText(id, index, textBlock.parse(content_block).text);
    }
    if (type === "content_block_delta") {
      const { index, delta } = blockDelta.parse(wire);
      if (delta.type === "text_delta") {
        return appendText(id, index, textDelta.parse(delta).text);
      }
    }
    if (type === "content_block_stop") z.object({ index: blockIndex }).parse(wire);
  }

  function appendText(
    id: string | undefined,
    index: number,
    delta: string,
  ): ClaudeOutput | undefined {
    if (id === undefined || delta.length === 0) return;
    const state = progress(id);
    if (index < state.completeBlockCount) return;
    state.streamedText.set(index, (state.streamedText.get(index) ?? "") + delta);
    return { kind: "text_delta", delta };
  }

  function* takeAssistant(envelope: Record<string, unknown>): Iterable<ClaudeOutput> {
    // Full assistant blocks follow their streamed copies in order. Even hidden blocks
    // advance the index. A response that has no stream events still supplies text here.
    if (typeof envelope["text"] === "string") {
      if (envelope["text"].length > 0) yield { kind: "text_delta", delta: envelope["text"] };
      return;
    }
    const message = messageContent.parse(envelope["message"]);
    const id = message.id ?? activeMessageId;
    const state = id === undefined ? undefined : progress(id);
    const startIndex = state?.completeBlockCount ?? 0;
    if (state) state.completeBlockCount += message.content.length;
    for (const [offset, block] of message.content.entries()) {
      const { type } = eventType.parse(block);
      if (type === "tool_use") toolBlock.parse(block);
      if (type !== "text") continue;
      const { text } = textBlock.parse(block);
      const index = startIndex + offset;
      const prefix = state?.streamedText.get(index) ?? "";
      if (!text.startsWith(prefix)) throw new InvalidClaudeOutput();
      state?.streamedText.delete(index);
      const suffix = text.slice(prefix.length);
      if (suffix) yield { kind: "text_delta", delta: suffix };
    }
  }

  function* takeUser(envelope: Record<string, unknown>): Iterable<ClaudeOutput> {
    // The CLI also echoes ordinary user input with string content.
    const message = userContent.parse(envelope["message"]);
    if (typeof message.content === "string") return;
    for (const block of message.content) {
      if (eventType.parse(block).type !== "tool_result") continue;
      const id = toolResultBlock.parse(block).tool_use_id;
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
