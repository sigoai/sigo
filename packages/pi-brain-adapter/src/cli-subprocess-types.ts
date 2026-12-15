// Shared types and declarations for personal subscription CLI brain subprocesses.
import type { CliMcpToolExecutor } from "./cli-mcp-bridge.ts";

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
  /** Thinking level the coding agent runs at; absent uses its own setting. */
  readonly effort?: string | undefined;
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
