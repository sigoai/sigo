import { rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { ReadStream } from "node:tty";

import { z } from "zod";

import { PERMISSION_KEYS, type ConversationEntry } from "../contract/entry.ts";
import { startAcpAgent } from "./acp-connection.ts";
import {
  mergeToolCall,
  parseToolCall,
  toolCallChange,
  toolCallFields,
  toolResultFields,
  type AcpToolCall,
} from "./acp-tools.ts";
import {
  BRIDGE_AGENTS,
  parseBridgeRequest,
  type BridgeAgent,
  type BridgeMessage,
} from "./bridge-protocol.ts";

// `sigo chat <agent>` (ADR-0012): the terminal's program. It starts the agent's ACP server, opens a conversation of
// its own with `session/new` (never one started elsewhere: agy has no lock, so a second writer silently loses turns),
// shows a minimal text view, reports status over OSC 7501 so the terminal shows in Inbox, and serves the conversation
// to Companion on `socketPath`. Messages come from Chat on any device or from the keyboard, and run one at a time.
// A permission request waits for one key in the terminal, typed there or sent by Quick reply from any device (decision
// 0104); while it waits the terminal reports `blocked`, so Inbox shows Needs you and settles the request everywhere.

const notificationSchema = z.looseObject({
  update: z.looseObject({
    sessionUpdate: z.string(),
    content: z.unknown().optional(),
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
  readonly output: NodeJS.WritableStream;
}): Promise<number> {
  const { agent, socketPath, cwd, input, output } = options;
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

  const entries: ConversationEntry[] = [];
  const subscribers = new Set<Socket>();
  let counter = 0;
  /** The kind of the chunk streamed last in this turn, so the next chunk of that kind continues it. */
  let streaming: "assistant" | "thinking" | undefined;
  const add = (entry: ConversationEntry) => {
    entries.push(entry);
    for (const socket of subscribers) send(socket, { op: "entries", entries: [entry] });
  };

  /** The next key typed answers a pending permission request instead of becoming part of a message. */
  let answerKey: ((key: string) => void) | undefined;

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
      if (kind && chunk) {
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
      tty?.setRawMode(true);
      const chosen = await new Promise<number>((resolve) => {
        answerKey = (key) => {
          const index = keyed.findIndex((option) => option.key === key);
          if (index < 0) return;
          answerKey = undefined;
          resolve(index);
        };
      });
      write(`${keyed[chosen]?.text ?? ""}\n`);
      status("working");
      const option = options[chosen];
      return {
        outcome: option
          ? { outcome: "selected", optionId: option.optionId }
          : { outcome: "cancelled" },
      };
    },
  });

  let sessionId: string;
  try {
    await acp.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    sessionId = sessionSchema.parse(
      await acp.request("session/new", { cwd, mcpServers: [] }),
    ).sessionId;
  } catch (error) {
    write(
      `\n${agent.name} could not start: ${error instanceof Error ? error.message : "unknown error"}\n`,
    );
    acp.close();
    return 1;
  }

  let queue = Promise.resolve();
  const prompt = (text: string, fromChat: boolean) => {
    add({ id: `user-${++counter}`, kind: "user", text, ...stamp() });
    // The keyboard already echoed what was typed here.
    if (fromChat) write(`\n› ${text}\n`);
    queue = queue.then(async () => {
      streaming = undefined;
      status("working");
      try {
        await acp.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The agent did not answer";
        add({ id: `assistant-${++counter}`, kind: "assistant", text: message, ...stamp() });
        write(`\n${message}`);
      }
      streaming = undefined;
      write("\n");
      status("idle");
    });
  };

  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });
  await rm(socketPath, { force: true });
  const server = createServer((socket) => {
    subscribers.add(socket);
    send(socket, { op: "hello", conversationId: sessionId, entries });
    const lines = createInterface({ input: socket });
    // readline re-emits the socket's errors; the socket's own handler closes it.
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      const request = parseBridgeRequest(line);
      if (!request) return;
      prompt(request.text, true);
      send(socket, { op: "prompted", seq: request.seq });
    });
    socket.on("close", () => subscribers.delete(socket));
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  status("idle");

  // Lines from the terminal are messages; while a permission request waits, a single key answers it.
  let typed = "";
  const onData = (data: Buffer | string) => {
    const text = data.toString();
    if (answerKey) {
      // Raw mode turns Ctrl+C into a byte; it still ends the bridge.
      if (text.includes("\x03")) process.kill(process.pid, "SIGINT");
      answerKey(text.trim().charAt(0));
      if (!answerKey) tty?.setRawMode(false);
      return;
    }
    const lines = (typed + text).split(/\r\n|\r|\n/);
    typed = lines.pop() ?? "";
    for (const line of lines) if (line.trim() !== "") prompt(line, false);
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
  return finished === "agent" ? 1 : 0;
}

/**
 * `sigo chat <agent> [--bridges <folder>]`: the Chat bridge on this terminal's standard streams, listening in
 * `folder` (default `defaultBridges`) where Companion looks for it. Resolves with the exit code.
 */
export async function chatBridgeMain(
  args: readonly string[],
  defaultBridges: string,
): Promise<number> {
  const [name = "", flag, folder] = args;
  const agent = Object.hasOwn(BRIDGE_AGENTS, name) ? BRIDGE_AGENTS[name] : undefined;
  const flagValid =
    flag === undefined || (flag === "--bridges" && folder !== undefined && isAbsolute(folder));
  if (!agent || !flagValid || args.length > 3) {
    process.stderr.write(
      `Usage: sigo chat <${Object.keys(BRIDGE_AGENTS).join("|")}> [--bridges <folder>]\n`,
    );
    return 2;
  }
  const socketPath = join(folder ?? defaultBridges, `${process.pid}.sock`);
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
    output: process.stdout,
  });
}
