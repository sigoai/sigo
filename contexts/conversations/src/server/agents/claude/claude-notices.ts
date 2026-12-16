import { z } from "zod";

import type { ConversationEntry } from "../../../contract/entry.ts";
import { errorNotice, firstLine } from "../kit.ts";

// What Claude Code records beside the messages that Chat shows as a notice (decision 0150): a hook's result, a message
// a hook blocked, and an API error. Shapes checked against Claude Code 2.1.348 transcripts.

type Notice = Extract<ConversationEntry, { kind: "notice" }>;

/** Characters of a hook's command kept before its output in a notice. */
const COMMAND_MAX_CHARS = 200;
const DETAIL_MAX_CHARS = 4096;

/**
 * A hook's result, an `attachment` record: what it printed, or the reason it blocked (exit code 2). Hooks that inject
 * context (`hook_additional_context`) are not results.
 */
const hookResultSchema = z.looseObject({
  type: z.enum(["hook_success", "hook_non_blocking_error", "hook_blocking_error"]),
  hookEvent: z.string().min(1).max(64),
  command: z.string().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  blockingError: z
    .looseObject({ blockingError: z.string(), command: z.string().optional() })
    .optional(),
});

/** A hook's JSON answer to Claude Code; only its `systemMessage` is meant for the user. */
const hookAnswerSchema = z.looseObject({ systemMessage: z.string().optional() });

/** How Claude Code words a message its hook blocked: the reason, then the message as typed. */
const BLOCKED = /^(?:UserPromptSubmit|UserPromptExpansion) operation blocked by hook:/;
const ORIGINAL_PROMPT = "\n\nOriginal prompt: ";

/** A `system` record Chat reads: a compaction's boundary, an API error Claude Code retries, or a blocked message. */
const systemSchema = z.looseObject({
  subtype: z.string().optional(),
  content: z.string().optional(),
  compactMetadata: z.looseObject({ preTokens: z.number().int().nonnegative() }).optional(),
  error: z
    .looseObject({ formatted: z.string().optional(), message: z.string().optional() })
    .optional(),
  retryAttempt: z.number().int().nonnegative().optional(),
  maxRetries: z.number().int().nonnegative().optional(),
  retryInMs: z.number().nonnegative().optional(),
});

/** What a hook said to the user: its plain output, or the `systemMessage` of its JSON answer. */
function hookSaid(stdout: string): string {
  const output = stdout.trim();
  if (!output.startsWith("{")) return output;
  try {
    return hookAnswerSchema.safeParse(JSON.parse(output)).data?.systemMessage ?? "";
  } catch {
    // Not JSON after all: it is plain output.
    return output;
  }
}

/**
 * A hook's result as a notice in the turn: `Stop hook`, its command and the first line it printed. A hook that only
 * answered Claude Code in JSON or logged to stderr said nothing to the user (Claude Code shows that in its transcript
 * view only), so it has none; a failed hook always does. A hook that blocked the user's message is `blocked`.
 */
export function hookNotice(
  attachment: unknown,
  id: string,
  at: string | undefined,
): Notice | undefined {
  const hook = hookResultSchema.safeParse(attachment);
  if (!hook.success) return undefined;
  const { type, hookEvent, command, stdout = "", stderr = "", blockingError } = hook.data;
  const reason = blockingError?.blockingError ?? stderr;
  if (type === "hook_blocking_error" && hookEvent === "UserPromptSubmit")
    return blockedNotice(id, reason, at);
  const said = type === "hook_success" ? hookSaid(stdout) : reason;
  if (type === "hook_success" && said === "") return undefined;
  const ran = firstLine(command ?? blockingError?.command ?? "").slice(0, COMMAND_MAX_CHARS);
  const detail = [ran, firstLine(said)].filter(Boolean).join(" · ");
  return {
    id,
    kind: "notice",
    text: type === "hook_non_blocking_error" ? `${hookEvent} hook error` : `${hookEvent} hook`,
    tone: "hook",
    ...(detail && { detail: detail.slice(0, DETAIL_MAX_CHARS) }),
    midTurn: true,
    ...(at && { at }),
  };
}

function blockedNotice(id: string, reason: string, at: string | undefined): Notice {
  const detail = reason.trim().slice(0, DETAIL_MAX_CHARS);
  return {
    id,
    kind: "notice",
    text: "Message blocked by a hook",
    tone: "blocked",
    ...(detail && { detail }),
    ...(at && { at }),
  };
}

/**
 * A `system` record: the notice it carries, or the context size before a compaction (`compact_boundary`), which the
 * summary record after it shows. Other system records (turn durations, Stop hook summaries) carry neither.
 */
export function systemRecord(
  record: unknown,
  id: string,
  at: string | undefined,
): { readonly notice?: Notice; readonly compacted?: number } {
  const parsed = systemSchema.safeParse(record);
  if (!parsed.success) return {};
  const { subtype, content, compactMetadata, error } = parsed.data;
  if (subtype === "compact_boundary" && compactMetadata)
    return { compacted: compactMetadata.preTokens };
  if (subtype === "api_error" && error) {
    const { retryAttempt, maxRetries, retryInMs } = parsed.data;
    const retry =
      retryAttempt !== undefined && maxRetries !== undefined && retryInMs !== undefined
        ? ` · Retrying in ${Math.max(1, Math.round(retryInMs / 1000))}s, attempt ${retryAttempt} of ${maxRetries}`
        : "";
    const failure = firstLine(error.formatted ?? error.message ?? "");
    return { notice: errorNotice(id, { detail: `${failure}${retry}`, at }) };
  }
  const blocked = content === undefined ? undefined : BLOCKED.exec(content);
  if (content === undefined || !blocked) return {};
  const reason = content.slice(blocked[0].length).split(ORIGINAL_PROMPT)[0] ?? "";
  return { notice: blockedNotice(id, reason, at) };
}

/** An API error Claude Code wrote in place of the agent's reply (`isApiErrorMessage`), as an error row. */
export function apiErrorNotice(id: string, text: string, at: string | undefined): Notice {
  return errorNotice(id, { detail: text.trim().replace(/^API Error:\s*/, ""), at });
}
