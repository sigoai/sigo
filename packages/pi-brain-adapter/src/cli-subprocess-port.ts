import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

import { z, ZodError } from "zod";

import { createClaudeStreamDecoder, InvalidClaudeOutput } from "./claude-stream.ts";
import {
  startCliMcpBridge,
  type CliMcpBridgeHandle,
  type CliMcpToolExecutor,
} from "./cli-mcp-bridge.ts";

/** Supported personal subscription CLI brain adapters quarantined in `@sigo/pi-brain-adapter` (ADR-0032). */
export type SubscriptionCliAdapterKind =
  | "claude-agent-sdk"
  | "codex-app-server"
  | "antigravity-acp";

/**
 * Built-in coding CLI shell/file-modification tools explicitly disabled on the Bot brain path
 * so brain turns can never bypass Sigo Guardrails (ADR-0032).
 */
export const DISABLED_NATIVE_BRAIN_TOOLS: readonly string[] = [
  "Bash",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "shell",
  "apply_patch",
  "write_file",
  "edit_file",
  "run_command",
  "exec",
];

/** Pi-free message representation sent to a personal subscription CLI subprocess. */
export interface CliBrainMessage {
  readonly entryId: string;
  readonly role: "user" | "assistant" | "toolResult";
  readonly text: string;
  readonly toolName?: string | undefined;
  readonly toolCallId?: string | undefined;
  readonly isError?: boolean | undefined;
}

/** Pi-free Sigo `BotToolPack` tool declaration exposed to a personal subscription CLI brain. */
export interface CliBrainToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

/** Request passed to `CliSubprocessPort.invoke` for one brain generation turn. */
export interface CliSubprocessRequest {
  readonly adapter: SubscriptionCliAdapterKind;
  readonly mode: "seed" | "delta";
  readonly botId: string;
  readonly compactionEpoch: number;
  readonly modelId: string;
  readonly cliSessionId?: string | undefined;
  readonly lastSyncedEntryId?: string | undefined;
  readonly systemPrompt?: string | undefined;
  readonly messages: readonly CliBrainMessage[];
  readonly tools: readonly CliBrainToolDefinition[];
  readonly disabledNativeTools: readonly string[];
  readonly mcpBridgeSocketPath?: string | undefined;
  readonly executeTool?: CliMcpToolExecutor | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Token usage metadata optionally reported by a CLI subprocess turn. */
export interface CliSubprocessUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number | undefined;
  readonly cacheWrite?: number | undefined;
}

/** Streaming event emitted by a personal subscription CLI brain subprocess. */
export type CliSubprocessEvent =
  | { readonly kind: "session"; readonly cliSessionId: string }
  | { readonly kind: "text_delta"; readonly delta: string }
  | { readonly kind: "thinking_started" }
  | { readonly kind: "tool_started"; readonly id: string; readonly name: string }
  | { readonly kind: "tool_finished"; readonly id: string; readonly name: string }
  | {
      readonly kind: "tool_call";
      readonly id: string;
      readonly name: string;
      readonly arguments: Record<string, unknown>;
    }
  | {
      readonly kind: "done";
      readonly cliSessionId?: string | undefined;
      readonly stopReason: "stop" | "toolUse" | "length";
      readonly usage?: CliSubprocessUsage | undefined;
    }
  | {
      readonly kind: "error";
      readonly code: CliSubprocessErrorCode;
      readonly message: string;
      readonly resetsAt?: number | undefined;
      /** Process exit code when the CLI exited non-zero. */
      readonly exitCode?: number | undefined;
      /** Last stderr lines the CLI printed before it stopped. */
      readonly stderrTail?: readonly string[] | undefined;
    }
  /** The CLI process started; `executable` is the program that was launched. */
  | { readonly kind: "spawned"; readonly executable: string };

/**
 * Why a coding plan subprocess turn ended without an answer. `first_event_timeout` and
 * `idle_timeout` come from `superviseCliTurns` deadlines, which also stop the process.
 */
export type CliSubprocessErrorCode =
  | "quota_exhausted"
  | "auth_failed"
  | "process_error"
  | "aborted"
  | "first_event_timeout"
  | "idle_timeout";

/**
 * Narrow, testable subprocess port abstracting `Claude Agent SDK`, `codex app-server`,
 * and `Antigravity ACP` CLI execution behind a uniform streaming contract.
 */
export interface CliSubprocessPort {
  invoke(request: CliSubprocessRequest): AsyncIterable<CliSubprocessEvent>;
  closeSession?(adapter: SubscriptionCliAdapterKind, cliSessionId: string): Promise<void>;
}

/** One coding plan process to start: the adapter, its CLI arguments, and Sigo's brain-turn variables. */
export interface CliLaunchRequest {
  readonly adapter: SubscriptionCliAdapterKind;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

const STDERR_TAIL_LINES = 20;
const MAX_CLAUDE_EVENT_BYTES = 4 * 1024 * 1024;

async function* readClaudeLines(stdout: Readable): AsyncIterable<string> {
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

/** How to start a coding plan process: program, argv, and the complete environment it gets. */
export interface CliLaunch {
  readonly file: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The coding agent's own program, reported in the `spawned` event when `file` is a shell wrapping it. */
  readonly executable: string;
}

export interface NodeCliSubprocessPortOptions {
  /**
   * Turn a launch request into a process. The host decides the executable (an absolute path from
   * host runtime discovery) and the environment; throwing reports a `process_error` for the turn.
   */
  readonly launch: (request: CliLaunchRequest) => CliLaunch;
  readonly cwd?: string | undefined;
  readonly executeTool?: CliMcpToolExecutor | undefined;
}

function formatPromptPayload(request: CliSubprocessRequest): string {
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

function isDefaultModelPlaceholder(adapter: SubscriptionCliAdapterKind, modelId: string): boolean {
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

function buildCliArgs(request: CliSubprocessRequest, mcpConfigPath?: string): string[] {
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
    if (mcpConfigPath) {
      args.push("--strict-mcp-config", "--mcp-config", mcpConfigPath);
    }
    if (request.mode === "delta" && request.cliSessionId) {
      args.push("--resume", request.cliSessionId);
    }
    return args;
  }

  if (request.adapter === "codex-app-server") {
    if (request.mode === "delta" && request.cliSessionId) {
      const args = ["exec", "resume", "--json", "--skip-git-repo-check"];
      if (includeModel) {
        args.push("--model", request.modelId);
      }
      args.push(request.cliSessionId, "-");
      return args;
    }
    const args = ["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only"];
    if (includeModel) {
      args.push("--model", request.modelId);
    }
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
  args.push(`--print=${prompt}`);
  return args;
}

function toPlainRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value));
}

function parseJsonLine(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return toPlainRecord(parsed);
  } catch {
    return undefined;
  }
}

function isQuotaText(text: string): boolean {
  return /(?:5[- ]hour|weekly|usage|quota)\s+limit|quota\s+(?:exhausted|exceeded)|insufficient_quota/i.test(
    text,
  );
}

function isAuthText(text: string): boolean {
  return /not logged in|please run \/login|authentication_failed|unauthorized|invalid api key/i.test(
    text,
  );
}

function extractClaudeAssistantText(obj: Record<string, unknown>): string | undefined {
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

function parseUsageObject(raw: unknown): CliSubprocessUsage | undefined {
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

/**
 * Production Node.js `CliSubprocessPort` invoking local personal subscription CLIs
 * (`claude`, `codex exec`, `agy --print`) with native shell/file tools restricted on the Bot brain path.
 */
export function createNodeCliSubprocessPort(
  options: NodeCliSubprocessPortOptions,
): CliSubprocessPort {
  return {
    async *invoke(request: CliSubprocessRequest): AsyncIterable<CliSubprocessEvent> {
      const toolExecutor = request.executeTool ?? options.executeTool;
      let mcpBridge: CliMcpBridgeHandle | undefined;
      if (request.tools.length > 0 && toolExecutor) {
        mcpBridge = await startCliMcpBridge({
          botId: request.botId,
          tools: request.tools,
          executeTool: toolExecutor,
        });
      }

      const prompt = formatPromptPayload(request);
      const args = buildCliArgs(request, mcpBridge?.configPath);

      let launch: CliLaunch;
      try {
        launch = options.launch({
          adapter: request.adapter,
          args,
          env: {
            SIGO_BRAIN_MODE: "1",
            SIGO_DISABLED_TOOLS: request.disabledNativeTools.join(","),
            ...(request.mcpBridgeSocketPath !== undefined && {
              SIGO_MCP_SOCKET: request.mcpBridgeSocketPath,
            }),
            ...(mcpBridge !== undefined && {
              SIGO_MCP_URL: mcpBridge.url,
              SIGO_MCP_TOKEN: mcpBridge.token,
              SIGO_MCP_CONFIG: mcpBridge.configPath,
            }),
          },
        });
      } catch (error) {
        await mcpBridge?.close();
        yield {
          kind: "error",
          code: "process_error",
          message: error instanceof Error ? error.message : "Coding plan could not be started.",
        };
        return;
      }

      const child = spawn(launch.file, launch.args, {
        cwd: options.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: launch.env,
      });

      const exited = new Promise<number | null>((resolve) => {
        child.once("close", (code) => resolve(code));
      });
      const onAbort = () => {
        const signal =
          request.adapter === "claude-agent-sdk" || request.adapter === "codex-app-server"
            ? "SIGINT"
            : "SIGTERM";
        child.kill(signal);
      };
      if (request.signal?.aborted) onAbort();
      else request.signal?.addEventListener("abort", onAbort, { once: true });

      const stderrChunks: string[] = [];
      child.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk.toString("utf8"));
      });
      child.once("error", (error) => {
        // A spawn failure ends the streams; report it as the turn's stderr instead of crashing.
        stderrChunks.push(error.message);
      });

      if (request.adapter === "claude-agent-sdk" || request.adapter === "codex-app-server") {
        // Deliver prompt over stdin so flags like `--tools ""` or `--sandbox` never swallow positional text.
        child.stdin.write(`${prompt}\n`);
      }
      child.stdin.end();

      let capturedSessionId = request.cliSessionId;
      let terminalEvent: CliSubprocessEvent | undefined;
      let emittedText = false;
      const claude =
        request.adapter === "claude-agent-sdk" ? createClaudeStreamDecoder() : undefined;
      let sawClaudePartial = false;

      try {
        yield { kind: "spawned", executable: launch.executable };
        const lines = claude
          ? readClaudeLines(child.stdout)
          : createInterface({ input: child.stdout, crlfDelay: Infinity });
        for await (const line of lines) {
          if (request.signal?.aborted) continue;
          const obj = parseJsonLine(line);
          if (!obj) {
            if (line.trim().length === 0) continue;
            if (claude) throw new InvalidClaudeOutput();
            emittedText = true;
            yield { kind: "text_delta", delta: line };
            continue;
          }

          const sessionId =
            typeof obj["session_id"] === "string"
              ? obj["session_id"]
              : typeof obj["cliSessionId"] === "string"
                ? obj["cliSessionId"]
                : typeof obj["thread_id"] === "string"
                  ? obj["thread_id"]
                  : typeof obj["conversation_id"] === "string"
                    ? obj["conversation_id"]
                    : undefined;
          if (sessionId && sessionId !== capturedSessionId) {
            capturedSessionId = sessionId;
            yield { kind: "session", cliSessionId: sessionId };
          }

          // Antigravity (`agy --output-format stream-json`) envelope format: `{ event: ... }`.
          const agyEvent = typeof obj["event"] === "string" ? obj["event"] : undefined;
          if (agyEvent === "step_update") {
            const step = toPlainRecord(obj["step_update"]);
            if (
              step?.["step_type"] === "agent_response" &&
              typeof step["text_delta"] === "string"
            ) {
              if (step["text_delta"].length > 0) {
                emittedText = true;
                yield { kind: "text_delta", delta: step["text_delta"] };
              }
            }
            continue;
          }
          if (agyEvent === "result") {
            const res = toPlainRecord(obj["result"]);
            const resConvId =
              typeof res?.["conversation_id"] === "string" ? res["conversation_id"] : undefined;
            if (resConvId && resConvId !== capturedSessionId) {
              capturedSessionId = resConvId;
              yield { kind: "session", cliSessionId: resConvId };
            }
            const status = typeof res?.["status"] === "string" ? res["status"] : "SUCCESS";
            if (status !== "SUCCESS") {
              const msg =
                typeof res?.["error"] === "string"
                  ? res["error"]
                  : typeof res?.["response"] === "string"
                    ? res["response"]
                    : `Antigravity CLI failed (${status})`;
              terminalEvent = {
                kind: "error",
                code: isQuotaText(msg)
                  ? "quota_exhausted"
                  : isAuthText(msg)
                    ? "auth_failed"
                    : "process_error",
                message: msg,
              };
              continue;
            }
            if (
              !emittedText &&
              typeof res?.["response"] === "string" &&
              res["response"].length > 0
            ) {
              emittedText = true;
              yield { kind: "text_delta", delta: res["response"] };
            }
            const usage = parseUsageObject(res?.["usage"]);
            terminalEvent = {
              kind: "done",
              ...(capturedSessionId !== undefined && { cliSessionId: capturedSessionId }),
              stopReason: "stop",
              ...(usage !== undefined && { usage }),
            };
            continue;
          }
          if (agyEvent === "init") {
            continue;
          }

          const eventType = typeof obj["type"] === "string" ? obj["type"] : undefined;
          if (
            eventType === "system" ||
            eventType === "thread.started" ||
            eventType === "turn.started"
          ) {
            continue;
          }
          if (claude && typeof obj["parent_tool_use_id"] === "string") continue;
          if (claude && eventType === "result") {
            const result = claudeResultSchema.parse(obj);
            if ("errors" in result) obj["result"] = result.errors.join("\n");
          }

          if (claude && eventType === "stream_event") {
            sawClaudePartial = true;
            const event = claude.takePartial(obj);
            if (event) {
              if (event.kind === "text_delta") emittedText = true;
              yield event;
            }
          } else if (claude && eventType === "user") {
            yield* claude.takeUser(obj);
          } else if (eventType === "text_delta" && typeof obj["delta"] === "string") {
            emittedText = true;
            yield { kind: "text_delta", delta: obj["delta"] };
          } else if (eventType === "assistant") {
            if (obj["is_api_error_message"] === true || typeof obj["error"] === "string") {
              const msg =
                extractClaudeAssistantText(obj) ??
                (typeof obj["error"] === "string" ? obj["error"] : "CLI assistant error");
              terminalEvent = {
                kind: "error",
                code: isQuotaText(msg)
                  ? "quota_exhausted"
                  : isAuthText(msg)
                    ? "auth_failed"
                    : "process_error",
                message: msg,
              };
              continue;
            }
            if (claude) {
              for (const event of claude.takeAssistant(obj)) {
                emittedText = true;
                yield event;
              }
            } else {
              const assistantText = extractClaudeAssistantText(obj);
              if (assistantText && assistantText.length > 0) {
                emittedText = true;
                yield { kind: "text_delta", delta: assistantText };
              }
            }
          } else if (eventType === "item.completed") {
            // Codex (`codex exec --json`) item completion event.
            const item = toPlainRecord(obj["item"]);
            if (item?.["type"] === "agent_message" && typeof item["text"] === "string") {
              emittedText = true;
              yield { kind: "text_delta", delta: item["text"] };
            }
          } else if (eventType === "turn.completed") {
            const usage = parseUsageObject(obj["usage"]);
            terminalEvent = {
              kind: "done",
              ...(capturedSessionId !== undefined && { cliSessionId: capturedSessionId }),
              stopReason: "stop",
              ...(usage !== undefined && { usage }),
            };
          } else if (eventType === "turn.failed") {
            const errObj = toPlainRecord(obj["error"]);
            const msg =
              typeof errObj?.["message"] === "string" ? errObj["message"] : "Codex turn failed";
            terminalEvent = {
              kind: "error",
              code: isQuotaText(msg)
                ? "quota_exhausted"
                : isAuthText(msg)
                  ? "auth_failed"
                  : "process_error",
              message: msg,
            };
          } else if (
            eventType === "tool_call" &&
            typeof obj["id"] === "string" &&
            typeof obj["name"] === "string"
          ) {
            const rawArgs = obj["arguments"];
            const argsObj = toPlainRecord(rawArgs) ?? {};
            yield { kind: "tool_call", id: obj["id"], name: obj["name"], arguments: argsObj };
          } else if (eventType === "result" && typeof obj["result"] === "string") {
            if (obj["is_error"] === true) {
              const msg = obj["result"] || "CLI provider error";
              terminalEvent = {
                kind: "error",
                code: isQuotaText(msg)
                  ? "quota_exhausted"
                  : isAuthText(msg)
                    ? "auth_failed"
                    : "process_error",
                message: msg,
              };
              continue;
            }
            if (!emittedText && obj["result"].length > 0) {
              emittedText = true;
              yield { kind: "text_delta", delta: obj["result"] };
            }
            const usage = parseUsageObject(obj["usage"]);
            terminalEvent = {
              kind: "done",
              ...(capturedSessionId !== undefined && { cliSessionId: capturedSessionId }),
              stopReason: "stop",
              ...(usage !== undefined && { usage }),
            };
          } else if (eventType === "error") {
            const msg = typeof obj["message"] === "string" ? obj["message"] : "CLI provider error";
            const resetsAt = typeof obj["resetsAt"] === "number" ? obj["resetsAt"] : undefined;
            terminalEvent = {
              kind: "error",
              code: isQuotaText(msg)
                ? "quota_exhausted"
                : isAuthText(msg)
                  ? "auth_failed"
                  : "process_error",
              message: msg,
              ...(resetsAt !== undefined && { resetsAt }),
            };
          }
        }

        // Wait for the CLI process to exit and release its session/thread lock before emitting the terminal event.
        const exitCode = await exited;
        if (claude) yield* claude.finishTools();

        if (request.signal?.aborted) {
          yield { kind: "error", code: "aborted", message: "CLI brain turn aborted." };
          return;
        }

        if (terminalEvent) {
          yield terminalEvent;
          return;
        }

        if (exitCode && exitCode !== 0) {
          const stderr = stderrChunks.join("").trim() || `CLI exited with code ${exitCode}`;
          const stderrTail = stderrChunks
            .join("")
            .split("\n")
            .map((line) => line.trimEnd())
            .filter((line) => line.length > 0)
            .slice(-STDERR_TAIL_LINES);
          yield {
            kind: "error",
            code: isQuotaText(stderr)
              ? "quota_exhausted"
              : isAuthText(stderr)
                ? "auth_failed"
                : "process_error",
            message: stderr,
            exitCode,
            ...(stderrTail.length > 0 && { stderrTail }),
          };
          return;
        }
        if (sawClaudePartial) {
          yield {
            kind: "error",
            code: "process_error",
            message: "Claude CLI stream ended before its result.",
          };
          return;
        }
        yield {
          kind: "done",
          ...(capturedSessionId !== undefined && { cliSessionId: capturedSessionId }),
          stopReason: "stop",
        };
      } catch (error: unknown) {
        if (!claude || (!(error instanceof ZodError) && !(error instanceof InvalidClaudeOutput))) {
          throw error;
        }
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
        await exited;
        yield* claude.finishTools();
        yield request.signal?.aborted
          ? { kind: "error", code: "aborted", message: "CLI brain turn aborted." }
          : {
              kind: "error",
              code: "process_error",
              message: "Claude CLI produced an invalid or oversized stream event.",
            };
      } finally {
        request.signal?.removeEventListener("abort", onAbort);
        await mcpBridge?.close();
      }
    },
  };
}
