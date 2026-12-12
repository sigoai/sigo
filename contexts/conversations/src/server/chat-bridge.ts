import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { ReadStream } from "node:tty";
import { parseArgs, promisify } from "node:util";

import { z } from "zod";

import { PERMISSION_KEYS, type ConversationEntry } from "../contract/entry.ts";
import type { ConversationCommand, ConversationConfigOption } from "../contract/protocol.ts";
import { AcpError, startAcpAgent } from "./acp-connection.ts";
import { parseAcpCommands, parseAcpConfigOptions } from "./acp-controls.ts";
import { acpPlanTasks } from "./acp-plan.ts";
import {
  mergeToolCall,
  parseToolCall,
  toolCallChange,
  toolCallFields,
  toolResultFields,
  type AcpToolCall,
} from "./acp-tools.ts";
import {
  claimConversation,
  recordedSession,
  recordSession,
  releaseConversation,
  type Choices,
} from "./bridge-conversation.ts";
import {
  BRIDGE_AGENTS,
  bridgeAgentAt,
  parseBridgeRequest,
  type BridgeAgent,
  type BridgeMessage,
} from "./bridge-protocol.ts";
import { versionWithin } from "./claude-session.ts";

// `sigo chat <agent>` (ADR-0012): the terminal's program. It starts the agent's ACP server, opens a conversation of its
// own with `session/new` (never one started elsewhere: agy has no lock, so a second writer silently loses turns), and
// records it so the same terminal run again (a rerun, or a restore after a restart) reopens it with `session/load`,
// which replays its history. It shows a minimal text view, reports status over OSC 7501 so the terminal shows in Inbox,
// and serves the conversation to Host daemon on `socketPath`. Messages come from Chat on any device or from the keyboard,
// and run one at a time. A permission request waits for one key in the terminal, typed there or sent by Quick reply
// from any device (decision 0106); while it waits the terminal reports `blocked`, so Inbox shows Needs you and settles
// the request everywhere. Stop from Chat, or Esc or Ctrl+C in the terminal while the agent works, cancels the turn
// through ACP `session/cancel` (SIGO-512); the agent keeps what it said, and the turn ends with a Stopped notice.
// Chat also gets the agent's settings and slash commands. A setting switched from Chat is recorded with the
// conversation and set again after `session/load`, since the agent starts a reopened conversation from its defaults.

const notificationSchema = z.looseObject({
  update: z.looseObject({
    sessionUpdate: z.string(),
    content: z.unknown().optional(),
    availableCommands: z.unknown().optional(),
    configOptions: z.unknown().optional(),
  }),
});
const textSchema = z.looseObject({ type: z.literal("text"), text: z.string().min(1) });
const permissionSchema = z.looseObject({
  toolCall: z.unknown(),
  options: z
    .array(
      z.looseObject({
        optionId: z.string().min(1),
        name: z.string().min(1).max(256),
        kind: z.string(),
      }),
    )
    .min(1),
});
const sessionSchema = z.looseObject({ sessionId: z.string().min(1).max(256) });
const promptResultSchema = z.looseObject({ stopReason: z.string() });
/** `session/new`, `session/load` and `session/set_config_option` all answer with the settings. */
const configResultSchema = z.looseObject({ configOptions: z.unknown().optional() });
const initializeSchema = z.looseObject({
  agentCapabilities: z
    .looseObject({
      promptCapabilities: z.looseObject({ image: z.boolean().optional() }).optional(),
    })
    .optional(),
});

/**
 * Images attached and not yet sent that the bridge keeps.
 * shortcut: an image whose name is removed from the draft stays until it is one of the oldest past this many; track
 * drafts if memory ever matters.
 */
const KEPT_IMAGES = 16;
const IMAGE_NAME = /\[Image (\d+)\]/g;
/** A message starting with `/name`: a command when the agent reported that name. */
const COMMAND = /^\/([^\s/]+)(?:\s|$)/;

/** ACP's `auth_required` error: the agent is not signed in. */
const AUTH_REQUIRED = -32000;
const VERSION_TIMEOUT_MS = 5_000;
/** How long Stop waits for the agent to end its turn once told to cancel; it took 13 ms with agy 1.5.27. */
const STOP_WAIT_MS = 5_000;
const ESC = "\x1b";
const CTRL_C = "\x03";

const signedOut = (error: unknown) => error instanceof AcpError && error.code === AUTH_REQUIRED;

/** What the agent's version command prints, when outside the versions the bridge drives (ADR-0012 fail safe). */
async function unsupportedVersion(agent: BridgeAgent): Promise<string | undefined> {
  if (!agent.versions) return undefined;
  const [file = "", ...args] = agent.versions.command;
  const printed = await promisify(execFile)(file, args, { timeout: VERSION_TIMEOUT_MS }).then(
    ({ stdout }) => stdout.trim().split("\n")[0] ?? "",
    () => "",
  );
  return versionWithin(printed, agent.versions) ? undefined : printed;
}

/** The entry kind an ACP update streams text into, if any. */
function streamedKind(sessionUpdate: string): "assistant" | "thinking" | undefined {
  if (sessionUpdate === "agent_message_chunk") return "assistant";
  if (sessionUpdate === "agent_thought_chunk") return "thinking";
  return undefined;
}

const send = (socket: Socket, message: BridgeMessage) =>
  socket.write(`${JSON.stringify(message)}\n`);
const stamp = () => ({ at: new Date().toISOString() });

/** Runs until the agent exits or the terminal closes; resolves with the exit code for the terminal. */
export async function runChatBridge(options: {
  readonly agent: BridgeAgent;
  readonly socketPath: string;
  readonly cwd: string;
  readonly input: NodeJS.ReadableStream;
  readonly output: Pick<NodeJS.WritableStream, "write">;
  /** Where the bridge records the conversation it creates, so a later run in this terminal reopens it. */
  readonly conversationFile?: string | undefined;
}): Promise<number> {
  const { agent, socketPath, cwd, input, output, conversationFile } = options;
  // On a real terminal a permission key comes without Enter (raw mode), as Quick reply sends it; otherwise the terminal
  // echoes and edits lines itself.
  const tty = input instanceof ReadStream ? input : undefined;
  const write = (text: string) => output.write(text);
  const status = (state: "working" | "idle" | "blocked", question?: string) => {
    const asked = question
      ? `:kind=permission:msg=${Buffer.from(question).toString("base64")}`
      : "";
    write(`\x1b]7501;state=${state}${asked}:app=${agent.app}\x1b\\`);
  };
  write(
    `${agent.name} · Sigo Chat\nMessages from Chat on any device show here. Type a message and press Enter.\n`,
  );
  if (conversationFile && !(await claimConversation(conversationFile))) {
    write("\nThis conversation is open in another terminal, so this one stops here.\n");
    return 1;
  }
  const unsupported = await unsupportedVersion(agent);
  if (unsupported !== undefined)
    write(
      `\n${unsupported ? `${agent.name} ${unsupported}` : `This version of ${agent.name}`} is not supported by this version of Sigo, so Chat is unavailable. It still works here.\n`,
    );

  const entries: ConversationEntry[] = [];
  const subscribers = new Set<Socket>();
  let counter = 0;
  /** The kind of the chunk streamed last in this turn, so the next chunk of that kind continues it. */
  let streaming: "assistant" | "thinking" | "user" | undefined;
  /** While `session/load` replays the conversation, its user turns arrive as chunks too. */
  let loading = false;
  const add = (entry: ConversationEntry) => {
    entries.push(entry);
    for (const socket of subscribers) send(socket, { op: "entries", entries: [entry] });
  };
  let commands: readonly ConversationCommand[] = [];
  let config: readonly ConversationConfigOption[] = [];
  let chosen: Choices = {};
  /** Takes the settings the agent reported, when it reported any, and shows them in every open Chat. */
  const applyConfig = (reported: unknown) => {
    if (reported === undefined) return;
    config = parseAcpConfigOptions(reported);
    for (const socket of subscribers) send(socket, { op: "config", options: config });
  };

  /** The next key typed answers a pending permission request instead of becoming part of a message. */
  let answerKey: ((key: string) => void) | undefined;
  /** Answers the pending permission request as cancelled, which ACP asks of a client that cancels the turn. */
  let cancelPermission: (() => void) | undefined;

  // Each call's fields as they arrive; its row is added once, and its result once it ends.
  const calls = new Map<string, AcpToolCall>();
  const shown = new Set<string>();
  const ended = new Set<string>();
  const noteCall = (update: AcpToolCall): AcpToolCall => {
    const call = mergeToolCall(calls.get(update.toolCallId), update);
    calls.set(call.toolCallId, call);
    streaming = undefined;
    if (!shown.has(call.toolCallId)) {
      shown.add(call.toolCallId);
      add({ id: `tool-${++counter}`, kind: "tool_call", ...toolCallFields(call, cwd), ...stamp() });
      write(`\n· ${call.title ?? call.name ?? "Tool call"}\n`);
    }
    const outcome =
      call.status === "completed" ? "done" : call.status === "failed" ? "failed" : undefined;
    if (outcome && !ended.has(call.toolCallId)) {
      ended.add(call.toolCallId);
      add({
        id: `${call.toolCallId}:result`,
        kind: "tool_result",
        ...toolResultFields(call, outcome),
        ...stamp(),
      });
      if (outcome === "failed") write("  failed\n");
    }
    return call;
  };

  const acp = startAcpAgent(agent.command, {
    cwd,
    onNotification(method, params) {
      if (method !== "session/update") return;
      const notification = notificationSchema.safeParse(params);
      if (!notification.success) return;
      const { update } = notification.data;
      const kind = streamedKind(update.sessionUpdate);
      const chunk = textSchema.safeParse(update.content).data?.text;
      if (loading && update.sessionUpdate === "user_message_chunk" && chunk) {
        add({ id: `user-${++counter}`, kind: "user", text: chunk, ...stamp() });
        streaming = "user";
        write(`\n› ${chunk}\n`);
      } else if (kind && chunk) {
        if (streaming !== kind) write(kind === "thinking" ? "\n(thinking) " : "\n");
        add({
          id: `${kind}-${++counter}`,
          kind,
          text: chunk,
          ...stamp(),
          ...(streaming === kind && { continues: true as const }),
        });
        streaming = kind;
        write(chunk);
      } else if (
        update.sessionUpdate === "tool_call" ||
        update.sessionUpdate === "tool_call_update"
      ) {
        const call = parseToolCall(update);
        if (call) noteCall(call);
      } else if (update.sessionUpdate === "plan") {
        const tasks = acpPlanTasks(update);
        if (tasks) add({ id: `plan-${++counter}`, kind: "plan", replace: true, tasks, ...stamp() });
      } else if (update.sessionUpdate === "config_option_update") {
        applyConfig(update.configOptions);
      } else if (update.sessionUpdate === "available_commands_update") {
        commands = parseAcpCommands(update.availableCommands);
        for (const socket of subscribers) send(socket, { op: "commands", commands });
      }
    },
    async onRequest(method, params) {
      if (method !== "session/request_permission") return undefined;
      const request = permissionSchema.safeParse(params);
      const asked = parseToolCall(request.data?.toolCall);
      if (!request.success || !asked) return { outcome: { outcome: "cancelled" } };
      const call = noteCall(asked);
      // The protocol's options in its order, one key each; Quick reply sends keys up to 9.
      const options = request.data.options.slice(0, PERMISSION_KEYS.length);
      const keyed = options.map((option, index) => ({
        key: PERMISSION_KEYS[index] ?? "9",
        text: option.name,
      }));
      const question = `Allow ${call.title ?? call.name ?? "this action"}?`;
      add({
        id: `permission-${++counter}`,
        kind: "permission",
        toolUseId: call.toolCallId,
        question,
        options: keyed,
        ...toolCallChange(call),
        ...stamp(),
      });
      write(`\n${question}\n${keyed.map(({ key, text }) => `  ${key}. ${text}`).join("\n")}\n`);
      status("blocked", question);
      // -1 when the turn is stopped instead.
      const answer = await new Promise<number>((resolve) => {
        const settle = (index: number) => {
          answerKey = undefined;
          cancelPermission = undefined;
          resolve(index);
        };
        answerKey = (key) => {
          const index = keyed.findIndex((option) => option.key === key);
          if (index >= 0) settle(index);
        };
        cancelPermission = () => settle(-1);
      });
      write(`${keyed[answer]?.text ?? ""}\n`);
      status("working");
      const option = options[answer];
      return {
        outcome: option
          ? { outcome: "selected", optionId: option.optionId }
          : { outcome: "cancelled" },
      };
    },
  });

  /** Switches a setting; false when the agent refused it, which leaves its settings as they were. */
  const setOption = async (id: string, configId: string, value: string): Promise<boolean> => {
    try {
      const result = await acp.request("session/set_config_option", {
        sessionId: id,
        configId,
        value,
      });
      applyConfig(configResultSchema.safeParse(result).data?.configOptions);
      return true;
    } catch {
      // Refused (or the agent exited): nothing changed.
      return false;
    }
  };
  /** Sets again what was chosen in a reopened conversation, where the agent still offers it. */
  const reapply = async (id: string, choices: Choices) => {
    chosen = choices;
    for (const [configId, value] of Object.entries(choices)) {
      const option = config.find((candidate) => candidate.id === configId);
      if (option?.value !== value && option?.choices.some((choice) => choice.value === value))
        await setOption(id, configId, value);
    }
  };

  /** Opens the conversation this terminal created before, else a new one it records; undefined while signed out. */
  const openSession = async (): Promise<string | undefined> => {
    const recorded = await recordedSession(conversationFile);
    if (recorded) {
      let loaded: { readonly result: unknown } | undefined;
      loading = true;
      try {
        loaded = {
          result: await acp.request("session/load", {
            sessionId: recorded.sessionId,
            cwd,
            mcpServers: [],
          }),
        };
      } catch (error) {
        if (signedOut(error)) return undefined;
        // The agent no longer has it: start over in a new conversation.
        entries.length = 0;
      } finally {
        loading = false;
        streaming = undefined;
        write("\n");
      }
      if (loaded) {
        applyConfig(configResultSchema.safeParse(loaded.result).data?.configOptions);
        await reapply(recorded.sessionId, recorded.config ?? {});
        return recorded.sessionId;
      }
    }
    try {
      const result = await acp.request("session/new", { cwd, mcpServers: [] });
      const created = sessionSchema.safeParse(result).data?.sessionId;
      if (!created) throw new Error("The agent did not start a conversation");
      applyConfig(configResultSchema.safeParse(result).data?.configOptions);
      chosen = {};
      if (conversationFile)
        await recordSession(conversationFile, created).catch(() =>
          write(
            "\nThis conversation could not be saved, so running this terminal again starts a new one.\n",
          ),
        );
      return created;
    } catch (error) {
      if (signedOut(error)) return undefined;
      throw error;
    }
  };
  // The agent's own program signs in.
  const signIn = () =>
    write(
      `\nSign in to ${agent.name}: run ${agent.command[0] ?? ""} in another terminal and log in, then press Enter here.\n`,
    );
  const couldNotStart = (error: unknown) =>
    write(
      `\n${agent.name} could not start: ${error instanceof Error ? error.message : "unknown error"}\n`,
    );

  let sessionId: string | undefined;
  let takesImages = false;
  const images = new Map<string, { readonly mimeType: string; readonly data: string }>();
  let imageCount = 0;
  /** Keeps an image for the message that names it; the name it goes by. */
  const attach = (mimeType: string, data: string): string => {
    const name = `[Image ${++imageCount}]`;
    images.set(name, { mimeType, data });
    for (const oldest of images.keys()) {
      if (images.size <= KEPT_IMAGES) break;
      images.delete(oldest);
    }
    return name;
  };
  try {
    const initialized = await acp.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    takesImages =
      initializeSchema.safeParse(initialized).data?.agentCapabilities?.promptCapabilities?.image ===
      true;
    sessionId = await openSession();
  } catch (error) {
    couldNotStart(error);
    acp.close();
    if (conversationFile) await releaseConversation(conversationFile);
    return 1;
  }
  if (sessionId === undefined) signIn();
  /** A setting switched from Chat, recorded with the conversation so a rerun sets it again. */
  const setConfig = async (configId: string, value: string): Promise<boolean> => {
    const id = sessionId;
    if (id === undefined || !(await setOption(id, configId, value))) return false;
    chosen = { ...chosen, [configId]: value };
    // Not recorded, the setting still holds until this bridge ends.
    if (conversationFile) await recordSession(conversationFile, id, chosen).catch(() => undefined);
    return true;
  };
  let retrying = false;
  const retrySignIn = async () => {
    if (retrying) return;
    retrying = true;
    try {
      sessionId = await openSession();
      if (sessionId === undefined) signIn();
      else write(`\nSigned in to ${agent.name}.\n`);
    } catch (error) {
      couldNotStart(error);
    } finally {
      retrying = false;
    }
  };

  let queue = Promise.resolve();
  /** The turn the agent is working on; `ended` settles once it has ended and the terminal reports idle. */
  let turn: { readonly sessionId: string; readonly ended: Promise<void> } | undefined;
  const cancel = () => {
    if (!turn) return;
    acp.notify("session/cancel", { sessionId: turn.sessionId });
    cancelPermission?.();
  };
  /** Stop from Chat: cancels the turn and waits for the agent to end it; with no turn running there is nothing to do. */
  const stopTurn = async (): Promise<"stopped" | "not_stopped"> => {
    const running = turn;
    if (!running) return "stopped";
    cancel();
    const ended = await Promise.race([
      running.ended.then(() => true),
      new Promise<false>((resolve) => setTimeout(resolve, STOP_WAIT_MS, false)),
    ]);
    return ended ? "stopped" : "not_stopped";
  };
  const prompt = (text: string, fromChat: boolean) => {
    const id = sessionId;
    if (id === undefined) return;
    // ACP sends a command as an ordinary message, which the agent recognizes.
    const command = COMMAND.exec(text)?.[1];
    const kind = commands.some(({ name }) => name === command) ? "command" : "user";
    add({ id: `${kind}-${++counter}`, kind, text, ...stamp() });
    // The keyboard already echoed what was typed here.
    if (fromChat) write(`\n› ${text}\n`);
    // Each image the message names goes with it, ahead of the text that says which is which.
    const named = [...text.matchAll(IMAGE_NAME)].flatMap(([name]) => {
      const image = images.get(name);
      images.delete(name);
      return image ? [{ type: "image", ...image }] : [];
    });
    const ran: Promise<void> = queue.then(async () => {
      turn = { sessionId: id, ended: ran };
      streaming = undefined;
      status("working");
      // A real terminal hands over each key while the agent works, so Esc or Ctrl+C can stop the turn.
      tty?.setRawMode(true);
      try {
        const result = await acp.request("session/prompt", {
          sessionId: id,
          prompt: [...named, { type: "text", text }],
        });
        if (promptResultSchema.safeParse(result).data?.stopReason === "cancelled") {
          add({
            id: `stopped-${++counter}`,
            kind: "notice",
            text: "Stopped",
            tone: "stopped",
            ...stamp(),
          });
          write("\nStopped");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "The agent did not answer";
        add({ id: `assistant-${++counter}`, kind: "assistant", text: message, ...stamp() });
        write(`\n${message}`);
      }
      streaming = undefined;
      write("\n");
      tty?.setRawMode(false);
      status("idle");
      turn = undefined;
    });
    queue = ran;
  };

  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });
  await rm(socketPath, { force: true });
  const server = createServer((socket) => {
    // No conversation for Chat (yet): say why and hang up; Host daemon asks again while the agent is signed out.
    if (unsupported !== undefined || sessionId === undefined) {
      const reason = unsupported === undefined ? "agent_signed_out" : "unsupported_agent_version";
      socket.on("error", () => socket.destroy());
      socket.end(`${JSON.stringify({ op: "unavailable", reason } satisfies BridgeMessage)}\n`);
      return;
    }
    subscribers.add(socket);
    send(socket, { op: "hello", conversationId: sessionId, entries, images: takesImages });
    if (config.length > 0) send(socket, { op: "config", options: config });
    if (commands.length > 0) send(socket, { op: "commands", commands });
    const lines = createInterface({ input: socket });
    // readline re-emits the socket's errors; the socket's own handler closes it.
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      const request = parseBridgeRequest(line);
      if (request?.op === "prompt") {
        prompt(request.text, true);
        send(socket, { op: "prompted", seq: request.seq });
      } else if (request?.op === "set_config") {
        const { seq, configId, value } = request;
        void setConfig(configId, value).then((ok) => send(socket, { op: "config_set", seq, ok }));
      } else if (request?.op === "stop") {
        const { seq } = request;
        void stopTurn().then((outcome) => send(socket, { op: "stopped", seq, outcome }));
      } else if (request?.op === "attach" && takesImages) {
        send(socket, {
          op: "attached",
          seq: request.seq,
          name: attach(request.type, request.data),
        });
      }
    });
    socket.on("close", () => subscribers.delete(socket));
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  status("idle");

  // Lines from the terminal are messages; while a permission request waits, a single key answers it.
  // shortcut: a line typed ahead while the agent works keeps what was typed then, which Backspace cannot reach once the
  // terminal edits lines again; give the bridge a line editor if that bothers anyone.
  let typed = "";
  /** Raw mode neither echoes nor edits lines, so while the agent works the bridge does both for a message typed ahead. */
  const editLine = (text: string) => {
    // Arrow keys and other sequences: lines typed ahead are edited with Backspace only.
    if (text.startsWith(ESC)) return;
    for (const char of text) {
      if (char === "\r" || char === "\n") {
        write("\n");
        if (typed.trim() !== "") prompt(typed, false);
        typed = "";
      } else if (char === "\x7f" || char === "\b") {
        if (typed === "") continue;
        typed = typed.replace(/[\s\S]$/u, "");
        write("\b \b");
      } else if (char >= " ") {
        typed += char;
        write(char);
      }
    }
  };
  const onData = (data: Buffer | string) => {
    const text = data.toString();
    // Esc or Ctrl+C while the agent works stops its turn, so core's stop key does too. Otherwise Ctrl+C ends the bridge.
    if (turn && (text === ESC || text.includes(CTRL_C))) return cancel();
    if (answerKey) return answerKey(text.trim().charAt(0));
    if (tty?.isRaw) return editLine(text);
    const lines = (typed + text).split(/\r\n|\r|\n/);
    typed = lines.pop() ?? "";
    for (const line of lines) {
      // Signed out, Enter tries again.
      if (sessionId === undefined) void retrySignIn();
      else if (line.trim() !== "") prompt(line, false);
    }
  };
  input.on("data", onData);
  const closed = new Promise<"terminal">((resolve) => {
    input.once("end", () => resolve("terminal"));
    input.once("close", () => resolve("terminal"));
  });
  const finished = await Promise.race([acp.exited.then(() => "agent" as const), closed]);
  input.off("data", onData);
  if (finished === "agent") write(`\n${agent.name} exited.\n`);
  server.close();
  for (const socket of subscribers) socket.destroy();
  acp.close();
  await rm(socketPath, { force: true });
  if (conversationFile) await releaseConversation(conversationFile);
  return finished === "agent" ? 1 : 0;
}

/** `sigo chat` arguments, or undefined when they are not valid. */
function bridgeArgs(args: readonly string[]) {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        bridges: { type: "string" },
        conversation: { type: "string" },
        executable: { type: "string" },
      },
      allowPositionals: true,
    });
  } catch {
    // Unknown or incomplete flags: the caller prints the usage.
    return undefined;
  }
  const { positionals, values } = parsed;
  const { executable, bridges, conversation } = values;
  const [name = ""] = positionals;
  const agent = Object.hasOwn(BRIDGE_AGENTS, name) ? BRIDGE_AGENTS[name] : undefined;
  const valid =
    positionals.length === 1 &&
    (bridges === undefined || isAbsolute(bridges)) &&
    (conversation === undefined || /^[\w-]{1,64}$/.test(conversation));
  if (!agent || !valid || executable === undefined || !isAbsolute(executable)) return undefined;
  return {
    agent: bridgeAgentAt(agent, executable),
    ...(bridges !== undefined && { bridges }),
    ...(conversation !== undefined && { conversation }),
  };
}

/**
 * `sigo chat <agent> --executable <path> [--bridges <folder>] [--conversation <id>]`: the Chat bridge on this
 * terminal's standard streams, starting the agent at `path` (absolute, from host runtime discovery) and listening in
 * `folder` (default `defaultBridges`) where Host daemon looks for it. With `id`, which the Create menu puts in
 * the terminal's command so a rerun or a restore passes it again, it records its conversation under that name and
 * reopens it on the next run. Resolves with the exit code.
 */
export async function chatBridgeMain(
  args: readonly string[],
  defaultBridges: string,
  options: { output?: Pick<NodeJS.WritableStream, "write">; reportUsage?: boolean } = {},
): Promise<number> {
  const parsed = bridgeArgs(args);
  if (!parsed) {
    if (options.reportUsage !== false)
      process.stderr.write(
        `Usage: sigo chat <${Object.keys(BRIDGE_AGENTS).join("|")}> --executable <path> [--bridges <folder>] [--conversation <id>]\n`,
      );
    return 2;
  }
  const { agent, bridges: folder = defaultBridges, conversation } = parsed;
  // shortcut: records are never removed (one small file per bridge terminal ever opened); prune them if that adds up.
  const conversationFile = conversation && join(folder, "conversations", `${conversation}.json`);
  const socketPath = join(folder, `${process.pid}.sock`);
  // Ctrl+C or a closed terminal ends the bridge at once; its socket must not outlive it.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      rmSync(socketPath, { force: true });
      process.exit(128 + (signal === "SIGHUP" ? 1 : signal === "SIGINT" ? 2 : 15));
    });
  }
  return runChatBridge({
    agent,
    socketPath,
    cwd: process.cwd(),
    input: process.stdin,
    output: options.output ?? process.stdout,
    conversationFile,
  });
}
