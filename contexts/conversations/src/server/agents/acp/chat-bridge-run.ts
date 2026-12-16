import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import type { Socket } from "node:net";
import { dirname } from "node:path";
import { ReadStream } from "node:tty";
import { promisify } from "node:util";

import { z } from "zod";

import { PERMISSION_KEYS, type ConversationEntry } from "../../../contract/entry.ts";
import type { ConversationCommand, ConversationConfigOption } from "../../../contract/protocol.ts";
import { type BridgeAgent, type BridgeMessage } from "../../bridge-protocol.ts";
import { errorNotice, STOPPED_NOTICE, versionWithin } from "../kit.ts";
import { startAcpAgent } from "./acp-connection.ts";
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
  recordSession,
  releaseConversation,
  type Choices,
} from "./bridge-conversation.ts";
import {
  CTRL_C,
  ESC,
  createBridgeSocketServer,
  createStatusReporter,
  closeBridge,
  terminalClosed,
  createTurnStopper,
  writeBridgeBanner,
  createImageAttachments,
  createLineEditor,
  createSessionController,
} from "./chat-bridge-support.ts";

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
const promptResultSchema = z.looseObject({ stopReason: z.string() });
/** `session/new`, `session/load` and `session/set_config_option` all answer with the settings. */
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
const IMAGE_NAME = /\[Image (\d+)\]/g;
/** A message starting with `/name`: a command when the agent reported that name. */
const COMMAND = /^\/([^\s/]+)(?:\s|$)/;

/** ACP's `auth_required` error: the agent is not signed in. */
const VERSION_TIMEOUT_MS = 5_000;
/** How long Stop waits for the agent to end its turn once told to cancel; it took 13 ms with agy 1.5.27. */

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
  const status = createStatusReporter(write, agent.app);
  writeBridgeBanner(write, agent.name);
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

  const sessions = createSessionController({
    acp,
    cwd,
    ...(conversationFile !== undefined && { conversationFile }),
    write,
    agent,
    getConfig: () => config,
    applyConfig,
    getChosen: () => chosen,
    setChosen: (next) => {
      chosen = next;
    },
    getEntries: () => entries,
    setLoading: (next) => {
      loading = next;
    },
    setStreaming: (next) => {
      streaming = next;
    },
  });

  let sessionId: string | undefined;
  let takesImages = false;
  const attachments = createImageAttachments();
  const images = attachments.images;
  const attach = (mimeType: string, data: string) => attachments.attach(mimeType, data);
  try {
    const initialized = await acp.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    takesImages =
      initializeSchema.safeParse(initialized).data?.agentCapabilities?.promptCapabilities?.image ===
      true;
    sessionId = await sessions.openSession();
  } catch (error) {
    sessions.couldNotStart(error);
    acp.close();
    if (conversationFile) await releaseConversation(conversationFile);
    return 1;
  }
  if (sessionId === undefined) sessions.signIn();
  /** A setting switched from Chat, recorded with the conversation so a rerun sets it again. */
  const setConfig = async (configId: string, value: string): Promise<boolean> => {
    const id = sessionId;
    if (id === undefined || !(await sessions.setOption(id, configId, value))) return false;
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
      sessionId = await sessions.openSession();
      if (sessionId === undefined) sessions.signIn();
      else write(`\nSigned in to ${agent.name}.\n`);
    } catch (error) {
      sessions.couldNotStart(error);
    } finally {
      retrying = false;
    }
  };

  let queue = Promise.resolve();
  /** The turn the agent is working on; `ended` settles once it has ended and the terminal reports idle. */
  let turn: { readonly sessionId: string; readonly ended: Promise<void> } | undefined;
  const turns = createTurnStopper({
    acp,
    getTurn: () => turn,
    cancelPermission: () => cancelPermission?.(),
  });
  const stopTurn = () => turns.stopTurn();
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
          add({ id: `stopped-${++counter}`, ...STOPPED_NOTICE, ...stamp() });
          write("\nStopped");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "The agent did not answer";
        // The request failed: an error row, never the agent's own words (decision 0150).
        add(errorNotice(`error-${++counter}`, { text: "Error", detail: message, ...stamp() }));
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
  const server = createBridgeSocketServer({
    unsupported,
    getSessionId: () => sessionId,
    subscribers,
    entries: () => entries,
    takesImages: () => takesImages,
    config: () => config,
    commands: () => commands,
    prompt,
    setConfig,
    stopTurn,
    attach,
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  status("idle");

  // Lines from the terminal are messages; while a permission request waits, a single key answers it.
  // shortcut: a line typed ahead while the agent works keeps what was typed then, which Backspace cannot reach once the
  // terminal edits lines again; give the bridge a line editor if that bothers anyone.
  let typed = "";
  const editor = createLineEditor(write, (text) => prompt(text, false));
  const onData = (data: Buffer | string) => {
    const text = data.toString();
    // Esc or Ctrl+C while the agent works stops its turn, so core's stop key does too. Otherwise Ctrl+C ends the bridge.
    if (turn && (text === ESC || text.includes(CTRL_C))) return turns.cancel();
    if (answerKey) return answerKey(text.trim().charAt(0));
    if (tty?.isRaw) return editor.edit(text);
    const lines = (typed + text).split(/\r\n|\r|\n/);
    typed = lines.pop() ?? "";
    for (const line of lines) {
      // Signed out, Enter tries again.
      if (sessionId === undefined) void retrySignIn();
      else if (line.trim() !== "") prompt(line, false);
    }
  };
  input.on("data", onData);
  const closed = terminalClosed(input);
  const finished = await Promise.race([acp.exited.then(() => "agent" as const), closed]);
  input.off("data", onData);
  if (finished === "agent") write(`\n${agent.name} exited.\n`);
  await closeBridge({ server, subscribers, acp, socketPath, conversationFile });
  return finished === "agent" ? 1 : 0;
}
