// Argument, usage, and JSON-line helpers for subscription CLI subprocesses.
import { type Readable } from "node:stream";

import { z } from "zod";

import { InvalidClaudeOutput } from "./claude-stream.ts";
import type {
  CliSubprocessRequest,
  CliSubprocessUsage,
  SubscriptionCliAdapterKind,
} from "./cli-subprocess-types.ts";

export const STDERR_TAIL_LINES = 20;
const MAX_CLAUDE_EVENT_BYTES = 4 * 1024 * 1024;

export async function* readClaudeLines(stdout: Readable): AsyncIterable<string> {
  let parts: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stdout.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new InvalidClaudeOutput();
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline < 0 ? chunk.length : newline;
      bytes += end - start;
      if (bytes > MAX_CLAUDE_EVENT_BYTES) throw new InvalidClaudeOutput();
      parts.push(chunk.subarray(start, end));
      if (newline < 0) break;
      yield Buffer.concat(parts, bytes).toString("utf8");
      parts = [];
      bytes = 0;
      start = newline + 1;
    }
  }
  if (bytes > 0) yield Buffer.concat(parts, bytes).toString("utf8");
}

const claudeResultSchema = z.union([
  z.object({ result: z.string(), is_error: z.boolean().optional() }),
  z.object({ is_error: z.literal(true), errors: z.array(z.string()).min(1) }),
]);

export type ClaudeResult =
  | { readonly result: string; readonly is_error?: boolean | undefined }
  | { readonly is_error: true; readonly errors: readonly string[] };

export function parseClaudeResult(obj: Record<string, unknown>): ClaudeResult {
  return claudeResultSchema.parse(obj);
}

export function formatPromptPayload(request: CliSubprocessRequest): string {
  const parts: string[] = [];
  if (request.mode === "seed" && request.systemPrompt) {
    parts.push(`<system>\n${request.systemPrompt}\n</system>`);
  }
  for (const msg of request.messages) {
    if (msg.role === "user") {
      parts.push(`[User]: ${msg.text}`);
    } else if (msg.role === "assistant") {
      parts.push(`[Assistant]: ${msg.text}`);
    } else {
      parts.push(`[ToolResult ${msg.toolName ?? "tool"} (${msg.toolCallId ?? ""})]: ${msg.text}`);
    }
  }
  return parts.join("\n\n");
}

export function isDefaultModelPlaceholder(
  adapter: SubscriptionCliAdapterKind,
  modelId: string,
): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized || normalized === "default") return true;
  if (
    adapter === "codex-app-server" &&
    (normalized === "gpt-5-codex" || normalized === "codex-mini")
  ) {
    return true;
  }
  if (
    adapter === "antigravity-acp" &&
    (normalized === "antigravity-default" ||
      normalized === "antigravity-pro" ||
      normalized === "antigravity-flash")
  ) {
    return true;
  }
  return false;
}

export function buildCliArgs(request: CliSubprocessRequest, mcpConfigPath?: string): string[] {
  const prompt = formatPromptPayload(request);
  const disallowed = request.disabledNativeTools.join(",");
  const includeModel = !isDefaultModelPlaceholder(request.adapter, request.modelId);

  if (request.adapter === "claude-agent-sdk") {
    const args = [
      "--print",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools",
      "",
      "--disallowedTools",
      disallowed,
    ];
    if (includeModel) {
      args.push("--model", request.modelId);
    }
    if (request.effort) {
      args.push("--effort", request.effort);
    }
    if (mcpConfigPath) {
      args.push("--strict-mcp-config", "--mcp-config", mcpConfigPath);
    }
    if (request.mode === "delta" && request.cliSessionId) {
      args.push("--resume", request.cliSessionId);
    }
    return args;
  }

  if (request.adapter === "codex-app-server") {
    const resume = request.mode === "delta" && request.cliSessionId;
    const args = resume
      ? ["exec", "resume", "--json", "--skip-git-repo-check"]
      : ["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only"];
    if (includeModel) {
      args.push("--model", request.modelId);
    }
    if (request.effort) {
      args.push("-c", `model_reasoning_effort="${request.effort}"`);
    }
    if (resume) args.push(resume);
    args.push("-");
    return args;
  }

  // antigravity-acp (`agy --output-format stream-json --print=<prompt>`)
  const args = ["--output-format", "stream-json"];
  if (request.mode === "delta" && request.cliSessionId) {
    args.push("--conversation", request.cliSessionId);
  }
  if (includeModel) {
    args.push("--model", request.modelId);
  }
  if (request.effort) {
    args.push("--effort", request.effort);
  }
  args.push(`--print=${prompt}`);
  return args;
}

export function toPlainRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value));
}

export function parseJsonLine(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return toPlainRecord(parsed);
  } catch {
    return undefined;
  }
}

export function isQuotaText(text: string): boolean {
  return /(?:5[- ]hour|weekly|usage|quota)\s+limit|quota\s+(?:exhausted|exceeded)|insufficient_quota/i.test(
    text,
  );
}

export function isAuthText(text: string): boolean {
  return /not logged in|please run \/login|authentication_failed|unauthorized|invalid api key/i.test(
    text,
  );
}

export function extractClaudeAssistantText(obj: Record<string, unknown>): string | undefined {
  if (typeof obj["text"] === "string") return obj["text"];
  const message = toPlainRecord(obj["message"]);
  if (!message) return undefined;
  const content = message["content"];
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const record = toPlainRecord(block);
    if (record?.["type"] === "text" && typeof record["text"] === "string") {
      parts.push(record["text"]);
    }
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

export function parseUsageObject(raw: unknown): CliSubprocessUsage | undefined {
  const u = toPlainRecord(raw);
  if (!u) return undefined;
  const input = typeof u["input_tokens"] === "number" ? u["input_tokens"] : 0;
  const output = typeof u["output_tokens"] === "number" ? u["output_tokens"] : 0;
  const cacheRead =
    typeof u["cached_input_tokens"] === "number"
      ? u["cached_input_tokens"]
      : typeof u["cache_read_tokens"] === "number"
        ? u["cache_read_tokens"]
        : typeof u["cache_read_input_tokens"] === "number"
          ? u["cache_read_input_tokens"]
          : undefined;
  const cacheWrite =
    typeof u["cache_write_input_tokens"] === "number"
      ? u["cache_write_input_tokens"]
      : typeof u["cache_creation_input_tokens"] === "number"
        ? u["cache_creation_input_tokens"]
        : undefined;
  return {
    input,
    output,
    ...(cacheRead !== undefined && { cacheRead }),
    ...(cacheWrite !== undefined && { cacheWrite }),
  };
}
