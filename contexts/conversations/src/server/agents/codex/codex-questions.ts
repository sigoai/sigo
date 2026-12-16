import { z } from "zod";

import { ASK_MAX_QUESTIONS } from "../../../contract/entry.ts";
import { askQuestion } from "../../ask-question.ts";
import type { TranscriptLineResult } from "../../transcript-tail.ts";
import { TOOL_OUTPUT_MAX_CHARS } from "../kit.ts";

const idSchema = z.string().min(1).max(256);
const questionCallSchema = z.looseObject({
  type: z.literal("function_call"),
  name: z.literal("request_user_input"),
  call_id: idSchema,
  arguments: z.string().max(256 * 1024),
});
const questionOutputSchema = z.looseObject({
  type: z.literal("function_call_output"),
  call_id: idSchema,
});
const questionArgumentsSchema = z.looseObject({
  questions: z
    .array(
      z.looseObject({
        header: z.string().optional(),
        question: z.string(),
        options: z
          .array(z.looseObject({ label: z.string(), description: z.string().optional() }))
          .nullish(),
      }),
    )
    .min(1),
});

/**
 * Codex's Plan-mode question tool (`request_user_input`, decision 0141). It blocks, so core reports it to Inbox, and
 * its only record is the call, written as a `response_item` before it runs, and the output that answers it; the other
 * `response_item`s repeat what an `item_completed` says. Its TUI (bottom_pane/request_user_input) shows one question at
 * a time, and a digit picks that option and moves on, submitting after the last, so the answer is one digit per
 * question. It adds `None of the above` after the options, which the card's `Other reply…` stands for.
 */
export function codexQuestionRecord(
  payload: unknown,
  at: string | undefined,
  asking: Set<string>,
): TranscriptLineResult {
  const output = questionOutputSchema.safeParse(payload);
  if (output.success) {
    if (!asking.delete(output.data.call_id)) return { kind: "ignored" };
    const done = {
      id: `${output.data.call_id}:output`,
      kind: "tool_result",
      toolUseId: output.data.call_id,
      status: "done",
      text: "",
      lineCount: 0,
      ...(at && { at }),
    } as const;
    return { kind: "entries", entries: [done] };
  }
  const call = questionCallSchema.safeParse(payload);
  if (!call.success) return { kind: "ignored" };
  let input: unknown;
  try {
    input = JSON.parse(call.data.arguments);
  } catch {
    return { kind: "malformed" };
  }
  const parsed = questionArgumentsSchema.safeParse(input);
  if (!parsed.success) return { kind: "malformed" };
  asking.add(call.data.call_id);
  const questions = parsed.data.questions.slice(0, ASK_MAX_QUESTIONS).map(askQuestion);
  const [first] = questions;
  if (!first) return { kind: "malformed" };
  const ask = {
    ...first,
    ...(questions.length > 1 && { several: true as const, questions }),
  };
  const asked = {
    id: call.data.call_id,
    kind: "tool_call",
    toolUseId: call.data.call_id,
    tool: "other",
    name: "request_user_input",
    text: first.question.slice(0, TOOL_OUTPUT_MAX_CHARS),
    ask,
    ...(at && { at }),
  } as const;
  return { kind: "entries", entries: [asked] };
}
