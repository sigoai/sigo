import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

import { z } from "zod";

import type { ConversationEntry } from "../../../contract/entry.ts";
import type { ConversationConfigOption } from "../../../contract/protocol.ts";
import { parseBridgeRequest, type BridgeAgent, type BridgeMessage } from "../../bridge-protocol.ts";
import { AcpError, type AcpConnection } from "./acp-connection.ts";
import {
  recordedSession,
  recordSession,
  releaseConversation,
  type Choices,
} from "./bridge-conversation.ts";

const AUTH_REQUIRED = -32000;

const sessionSchema = z.looseObject({ sessionId: z.string().min(1).max(256) });
const configResultSchema = z.looseObject({ configOptions: z.unknown().optional() });

const signedOut = (error: unknown) => error instanceof AcpError && error.code === AUTH_REQUIRED;

const send = (socket: import("node:net").Socket, message: BridgeMessage) =>
  socket.write(`${JSON.stringify(message)}\n`);

export const ESC = "\x1b";
export const CTRL_C = "\x03";

export function writeBridgeBanner(write: (text: string) => void, agentName: string): void {
  write(
    `${agentName} · Sigo Chat\nMessages from Chat on any device show here. Type a message and press Enter.\n`,
  );
}

const STOP_WAIT_MS = 5_000;
const KEPT_IMAGES = 16;

export interface ImageAttachments {
  readonly images: Map<string, { readonly mimeType: string; readonly data: string }>;
  attach(mimeType: string, data: string): string;
}

export function createImageAttachments(): ImageAttachments {
  const images = new Map<string, { readonly mimeType: string; readonly data: string }>();
  let imageCount = 0;
  return {
    images,
    attach(mimeType: string, data: string): string {
      const name = `[Image ${++imageCount}]`;
      images.set(name, { mimeType, data });
      for (const oldest of images.keys()) {
        if (images.size <= KEPT_IMAGES) break;
        images.delete(oldest);
      }
      return name;
    },
  };
}

export interface LineEditor {
  edit(text: string): void;
}

/** Raw mode neither echoes nor edits lines, so while the agent works the bridge does both for a message typed ahead. */
export function createLineEditor(
  write: (text: string) => void,
  submit: (text: string) => void,
): LineEditor {
  let typed = "";
  return {
    edit(text: string): void {
      // Arrow keys and other sequences: lines typed ahead are edited with Backspace only.
      if (text.startsWith(ESC)) return;
      for (const char of text) {
        if (char === "\r" || char === "\n") {
          write("\n");
          if (typed.trim() !== "") submit(typed);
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
    },
  };
}

export interface SessionControllerDeps {
  readonly acp: AcpConnection;
  readonly cwd: string;
  readonly conversationFile?: string | undefined;
  readonly write: (text: string) => void;
  readonly agent: BridgeAgent;
  getConfig(): readonly ConversationConfigOption[];
  applyConfig(reported: unknown): void;
  getChosen(): Choices;
  setChosen(choices: Choices): void;
  getEntries(): ConversationEntry[];
  setLoading(loading: boolean): void;
  setStreaming(streaming: undefined): void;
}

export interface SessionController {
  setOption(id: string, configId: string, value: string): Promise<boolean>;
  reapply(id: string, choices: Choices): Promise<void>;
  openSession(): Promise<string | undefined>;
  signIn(): void;
  couldNotStart(error: unknown): void;
}

export function createSessionController(deps: SessionControllerDeps): SessionController {
  const { acp, cwd, conversationFile, write, agent } = deps;
  /** Switches a setting; false when the agent refused it, which leaves its settings as they were. */
  const setOption = async (id: string, configId: string, value: string): Promise<boolean> => {
    try {
      const result = await acp.request("session/set_config_option", {
        sessionId: id,
        configId,
        value,
      });
      deps.applyConfig(configResultSchema.safeParse(result).data?.configOptions);
      return true;
    } catch {
      // Refused (or the agent exited): nothing changed.
      return false;
    }
  };
  /** Sets again what was chosen in a reopened conversation, where the agent still offers it. */
  const reapply = async (id: string, choices: Choices) => {
    deps.setChosen(choices);
    for (const [configId, value] of Object.entries(choices)) {
      const option = deps.getConfig().find((candidate) => candidate.id === configId);
      if (option?.value !== value && option?.choices.some((choice) => choice.value === value))
        await setOption(id, configId, value);
    }
  };

  /** Opens the conversation this terminal created before, else a new one it records; undefined while signed out. */
  const openSession = async (): Promise<string | undefined> => {
    const recorded = await recordedSession(conversationFile);
    if (recorded) {
      let loaded: { readonly result: unknown } | undefined;
      deps.setLoading(true);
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
        deps.getEntries().length = 0;
      } finally {
        deps.setLoading(false);
        deps.setStreaming(undefined);
        write("\n");
      }
      if (loaded) {
        deps.applyConfig(configResultSchema.safeParse(loaded.result).data?.configOptions);
        await reapply(recorded.sessionId, recorded.config ?? {});
        return recorded.sessionId;
      }
    }
    try {
      const result = await acp.request("session/new", { cwd, mcpServers: [] });
      const created = sessionSchema.safeParse(result).data?.sessionId;
      if (!created) throw new Error("The agent did not start a conversation");
      deps.applyConfig(configResultSchema.safeParse(result).data?.configOptions);
      deps.setChosen({});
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

  return { setOption, reapply, openSession, signIn, couldNotStart };
}

export interface BridgeSocketServerDeps {
  readonly unsupported: string | undefined;
  getSessionId(): string | undefined;
  readonly subscribers: Set<import("node:net").Socket>;
  entries(): readonly ConversationEntry[];
  takesImages(): boolean;
  config(): readonly ConversationConfigOption[];
  commands(): readonly import("../../../contract/protocol.ts").ConversationCommand[];
  prompt(text: string, fromChat: boolean): void;
  setConfig(configId: string, value: string): Promise<boolean>;
  stopTurn(): Promise<"stopped" | "not_stopped">;
  attach(mimeType: string, data: string): string;
}

export function createBridgeSocketServer(deps: BridgeSocketServerDeps): import("node:net").Server {
  return createServer((socket) => {
    // No conversation for Chat (yet): say why and hang up; Host daemon asks again while the agent is signed out.
    if (deps.unsupported !== undefined || deps.getSessionId() === undefined) {
      const reason =
        deps.unsupported === undefined ? "agent_signed_out" : "unsupported_agent_version";
      socket.on("error", () => socket.destroy());
      socket.end(`${JSON.stringify({ op: "unavailable", reason } satisfies BridgeMessage)}\n`);
      return;
    }
    const sessionId = deps.getSessionId();
    if (sessionId === undefined) return;
    deps.subscribers.add(socket);
    send(socket, {
      op: "hello",
      conversationId: sessionId,
      entries: deps.entries(),
      images: deps.takesImages(),
    });
    if (deps.config().length > 0) send(socket, { op: "config", options: deps.config() });
    if (deps.commands().length > 0) send(socket, { op: "commands", commands: deps.commands() });
    const lines = createInterface({ input: socket });
    // readline re-emits the socket's errors; the socket's own handler closes it.
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      const request = parseBridgeRequest(line);
      if (request?.op === "prompt") {
        deps.prompt(request.text, true);
        send(socket, { op: "prompted", seq: request.seq });
      } else if (request?.op === "set_config") {
        const { seq, configId, value } = request;
        void deps
          .setConfig(configId, value)
          .then((ok) => send(socket, { op: "config_set", seq, ok }));
      } else if (request?.op === "stop") {
        const { seq } = request;
        void deps.stopTurn().then((outcome) => send(socket, { op: "stopped", seq, outcome }));
      } else if (request?.op === "attach" && deps.takesImages()) {
        send(socket, {
          op: "attached",
          seq: request.seq,
          name: deps.attach(request.type, request.data),
        });
      }
    });
    socket.on("close", () => deps.subscribers.delete(socket));
    socket.on("error", () => socket.destroy());
  });
}

export function createStatusReporter(
  write: (text: string) => void,
  app: string,
): (state: "working" | "idle" | "blocked", question?: string) => void {
  return (state, question) => {
    const asked = question
      ? `:kind=permission:msg=${Buffer.from(question).toString("base64")}`
      : "";
    write(`\x1b]7501;state=${state}${asked}:app=${app}\x1b\\`);
  };
}

export interface TurnStopper {
  cancel(): void;
  stopTurn(): Promise<"stopped" | "not_stopped">;
}

export function createTurnStopper(deps: {
  readonly acp: AcpConnection;
  getTurn(): { readonly sessionId: string; readonly ended: Promise<void> } | undefined;
  cancelPermission(): void;
}): TurnStopper {
  const cancel = () => {
    const turn = deps.getTurn();
    if (!turn) return;
    deps.acp.notify("session/cancel", { sessionId: turn.sessionId });
    deps.cancelPermission();
  };
  return {
    cancel,
    async stopTurn(): Promise<"stopped" | "not_stopped"> {
      const running = deps.getTurn();
      if (!running) return "stopped";
      cancel();
      const ended = await Promise.race([
        running.ended.then(() => true),
        new Promise<false>((resolve) => setTimeout(resolve, STOP_WAIT_MS, false)),
      ]);
      return ended ? "stopped" : "not_stopped";
    },
  };
}

export async function closeBridge(deps: {
  readonly server: import("node:net").Server;
  readonly subscribers: Set<import("node:net").Socket>;
  readonly acp: AcpConnection;
  readonly socketPath: string;
  readonly conversationFile?: string | undefined;
}): Promise<void> {
  deps.server.close();
  for (const socket of deps.subscribers) socket.destroy();
  deps.acp.close();
  await rm(deps.socketPath, { force: true });
  if (deps.conversationFile) await releaseConversation(deps.conversationFile);
}

export function terminalClosed(input: NodeJS.ReadableStream): Promise<"terminal"> {
  return new Promise<"terminal">((resolve) => {
    input.once("end", () => resolve("terminal"));
    input.once("close", () => resolve("terminal"));
  });
}
