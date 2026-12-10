import { rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";

import { z } from "zod";

import type { ConversationEntry } from "../contract/entry.ts";
import { startAcpAgent } from "./acp-connection.ts";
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

const notificationSchema = z.looseObject({
  update: z.looseObject({
    sessionUpdate: z.string(),
    content: z.looseObject({ type: z.string(), text: z.string().optional() }).optional(),
    title: z.string().optional(),
  }),
});
const permissionSchema = z.looseObject({
  toolCall: z.looseObject({ title: z.string().optional() }).optional(),
  options: z.array(z.looseObject({ optionId: z.string(), kind: z.string() })),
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
  const write = (text: string) => output.write(text);
  const status = (state: "working" | "idle") =>
    write(`\x1b]7501;state=${state}:app=${agent.app}\x1b\\`);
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

  /** The next line typed answers a pending permission request instead of becoming a message. */
  let answerPermission: ((line: string) => void) | undefined;

  const acp = startAcpAgent(agent.command, {
    cwd,
    onNotification(method, params) {
      if (method !== "session/update") return;
      const notification = notificationSchema.safeParse(params);
      if (!notification.success) return;
      const { sessionUpdate, content, title } = notification.data.update;
      const kind = streamedKind(sessionUpdate);
      if (kind && content?.type === "text" && content.text) {
        if (streaming !== kind) write(kind === "thinking" ? "\n(thinking) " : "\n");
        add({
          id: `${kind}-${++counter}`,
          kind,
          text: content.text,
          ...stamp(),
          ...(streaming === kind && { continues: true as const }),
        });
        streaming = kind;
        write(content.text);
      } else if (sessionUpdate === "tool_call") {
        // shortcut: tool calls show only here, as a line; Chat draws them once tool rows land (SIGO-499).
        streaming = undefined;
        write(`\n· ${title ?? "Tool call"}\n`);
      }
    },
    async onRequest(method, params) {
      if (method !== "session/request_permission") return undefined;
      const request = permissionSchema.safeParse(params);
      if (!request.success) return { outcome: { outcome: "cancelled" } };
      const pick = (family: string) =>
        request.data.options.find((option) => option.kind === `${family}_once`) ??
        request.data.options.find((option) => option.kind.startsWith(family));
      // shortcut: answered in the terminal only; Chat's Allow/Deny card comes with SIGO-499.
      write(`\nAllow ${request.data.toolCall?.title ?? "this action"}? [y/N] `);
      const line = await new Promise<string>((resolve) => (answerPermission = resolve));
      const option = pick(/^y(es)?$/i.test(line.trim()) ? "allow" : "reject");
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

  const keyboard = createInterface({ input });
  keyboard.on("line", (line) => {
    const answer = answerPermission;
    answerPermission = undefined;
    if (answer) answer(line);
    else if (line.trim() !== "") prompt(line, false);
  });
  const closed = new Promise<"terminal">((resolve) =>
    keyboard.once("close", () => resolve("terminal")),
  );
  const ended = await Promise.race([acp.exited.then(() => "agent" as const), closed]);
  if (ended === "agent") write(`\n${agent.name} exited.\n`);
  keyboard.close();
  server.close();
  for (const socket of subscribers) socket.destroy();
  acp.close();
  await rm(socketPath, { force: true });
  return ended === "agent" ? 1 : 0;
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
