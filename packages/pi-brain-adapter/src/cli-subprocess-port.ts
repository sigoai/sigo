import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { ZodError } from "zod";

import { createClaudeStreamDecoder, InvalidClaudeOutput } from "./claude-stream.ts";
import { startCliMcpBridge, type CliMcpBridgeHandle } from "./cli-mcp-bridge.ts";
import {
  STDERR_TAIL_LINES,
  buildCliArgs,
  parseClaudeResult,
  extractClaudeAssistantText,
  formatPromptPayload,
  isAuthText,
  isQuotaText,
  parseJsonLine,
  parseUsageObject,
  readClaudeLines,
  toPlainRecord,
} from "./cli-subprocess-format.ts";
import type {
  CliLaunch,
  CliSubprocessEvent,
  CliSubprocessPort,
  CliSubprocessRequest,
  NodeCliSubprocessPortOptions,
} from "./cli-subprocess-types.ts";

export * from "./cli-subprocess-types.ts";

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
            const result = parseClaudeResult(obj);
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
