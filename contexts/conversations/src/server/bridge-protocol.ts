import {
  MAX_TERMINAL_IMAGE_BYTES,
  terminalImageTypeSchema,
  type TerminalImageType,
} from "@sigo/terminals/contract";
import { z } from "zod";

import { AGY_BRIDGE_APP } from "../contract/agents.ts";
import type { ConversationUnavailableReason } from "../contract/availability.ts";
import { conversationEntrySchema, type ConversationEntry } from "../contract/entry.ts";
import {
  CONVERSATIONS_MAX_COMMANDS,
  CONVERSATIONS_MAX_CONFIG_OPTIONS,
  conversationCommandSchema,
  conversationConfigOptionSchema,
  MAX_CONVERSATION_MESSAGE_CHARS,
  type ConversationCommand,
  type ConversationConfigOption,
} from "../contract/protocol.ts";

// The Chat bridge (ADR-0012): `sigo chat <agent>` runs as a terminal's program, drives the agent over ACP, and serves
// the conversation on a local socket named by its process ID, where Host daemon finds it from the terminal's
// `foreground.pid`. One JSON message per line each way.

/** An ACP agent the bridge can drive: one entry per agent, after a check of that vendor's terms. */
export interface BridgeAgent {
  /** `status.app` the bridge reports for it over OSC 7501. */
  readonly app: string;
  /** Shown in the bridge's terminal view. */
  readonly name: string;
  /** Starts the agent speaking ACP on stdio. In `BRIDGE_AGENTS` it starts with the command name; see `bridgeAgentAt`. */
  readonly command: readonly string[];
  /**
   * Versions the bridge drives (ADR-0012 fail safe): `command` prints the agent's version; outside `from` (inclusive)
   * to `below`, Chat is unavailable and only the terminal view is offered.
   */
  readonly versions?:
    | {
        readonly command: readonly string[];
        readonly from: readonly number[];
        readonly below: readonly number[];
      }
    | undefined;
}

export const BRIDGE_AGENTS: Readonly<Record<string, BridgeAgent>> = {
  // Probed with agy 1.5.27 (docs/prototypes/chat-view/FINDINGS.md).
  agy: {
    app: AGY_BRIDGE_APP,
    name: "Antigravity",
    command: ["agy", "acp"],
    versions: { command: ["agy", "--version"], from: [1, 5, 0], below: [2, 0, 0] },
  },
};

/**
 * The bridge agent started by `executable`, the absolute path host runtime discovery found in the login shell, for
 * both the agent and its version check: the bridge never looks the command name up on its own PATH (ADR-0057).
 */
export function bridgeAgentAt(agent: BridgeAgent, executable: string): BridgeAgent {
  const at = (command: readonly string[]) => [executable, ...command.slice(1)];
  return {
    ...agent,
    command: at(agent.command),
    ...(agent.versions && { versions: { ...agent.versions, command: at(agent.versions.command) } }),
  };
}

/** Why a bridge serves no conversation to Chat. */
export type BridgeUnavailable = Extract<
  ConversationUnavailableReason,
  "unsupported_agent_version" | "agent_signed_out"
>;

/** The bridge agent reporting `app`, if any. */
export function bridgeAgentFor(app: string | undefined): BridgeAgent | undefined {
  return Object.values(BRIDGE_AGENTS).find((agent) => agent.app === app);
}

/**
 * The bridge to Host daemon: the conversation so far on connect, then what it adds; a prompt's receipt. Instead of
 * `hello`, `unavailable` says why there is no conversation for Chat, and the bridge closes the connection.
 */
export type BridgeMessage =
  | {
      readonly op: "hello";
      readonly conversationId: string;
      readonly entries: readonly ConversationEntry[];
      /** The agent declared image input, so Chat can attach images. */
      readonly images: boolean;
    }
  | { readonly op: "unavailable"; readonly reason: BridgeUnavailable }
  | { readonly op: "entries"; readonly entries: readonly ConversationEntry[] }
  /** The agent's slash commands, sent after `hello` and whenever the agent reports them again. */
  | { readonly op: "commands"; readonly commands: readonly ConversationCommand[] }
  /** The agent's settings, sent after `hello` and whenever they change. */
  | { readonly op: "config"; readonly options: readonly ConversationConfigOption[] }
  /** A setting's answer: the agent took it (its new settings came first as `config`), or refused it. */
  | { readonly op: "config_set"; readonly seq: number; readonly ok: boolean }
  | { readonly op: "prompted"; readonly seq: number }
  /** Stop's answer: the turn ended (or none ran), or the agent did not end it in time. */
  | { readonly op: "stopped"; readonly seq: number; readonly outcome: "stopped" | "not_stopped" }
  | { readonly op: "attached"; readonly seq: number; readonly name: string };

/**
 * Host daemon to the bridge: a message from Chat for the agent, Stop for its turn, or an image pasted into Chat. The
 * bridge keeps the image and answers with the name that stands for it in a message (`[Image 1]`); a message naming it
 * carries the image.
 */
export type BridgeRequest =
  | { readonly op: "prompt"; readonly seq: number; readonly text: string }
  | { readonly op: "stop"; readonly seq: number }
  | {
      readonly op: "set_config";
      readonly seq: number;
      readonly configId: string;
      readonly value: string;
    }
  | {
      readonly op: "attach";
      readonly seq: number;
      readonly type: TerminalImageType;
      /** The image, base64. */
      readonly data: string;
    };

const bridgeMessageSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("hello"),
    conversationId: z.string().min(1).max(256),
    entries: z.array(conversationEntrySchema),
    images: z.boolean(),
  }),
  z.object({
    op: z.literal("unavailable"),
    reason: z.enum(["unsupported_agent_version", "agent_signed_out"]),
  }),
  z.object({ op: z.literal("entries"), entries: z.array(conversationEntrySchema) }),
  z.object({
    op: z.literal("commands"),
    commands: z.array(conversationCommandSchema).max(CONVERSATIONS_MAX_COMMANDS),
  }),
  z.object({
    op: z.literal("config"),
    options: z.array(conversationConfigOptionSchema).max(CONVERSATIONS_MAX_CONFIG_OPTIONS),
  }),
  z.object({ op: z.literal("config_set"), seq: z.number().int().nonnegative(), ok: z.boolean() }),
  z.object({ op: z.literal("prompted"), seq: z.number().int().nonnegative() }),
  z.object({
    op: z.literal("stopped"),
    seq: z.number().int().nonnegative(),
    outcome: z.enum(["stopped", "not_stopped"]),
  }),
  z.object({
    op: z.literal("attached"),
    seq: z.number().int().nonnegative(),
    name: z.string().min(1).max(64),
  }),
]);

const bridgeRequestSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("prompt"),
    seq: z.number().int().nonnegative(),
    text: z.string().min(1).max(MAX_CONVERSATION_MESSAGE_CHARS),
  }),
  z.object({ op: z.literal("stop"), seq: z.number().int().nonnegative() }),
  z.object({
    op: z.literal("set_config"),
    seq: z.number().int().nonnegative(),
    configId: z.string().min(1).max(128),
    value: z.string().min(1).max(256),
  }),
  z.object({
    op: z.literal("attach"),
    seq: z.number().int().nonnegative(),
    type: terminalImageTypeSchema,
    data: z
      .base64()
      .min(4)
      .max(4 * Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3)),
  }),
]);

/** Longest line either side reads; a conversation's whole history arrives in one `hello`. */
const MAX_BRIDGE_LINE_CHARS = 16 * 1024 * 1024;

function parseLine<T>(schema: z.ZodType<T>, line: string): T | undefined {
  if (line.length > MAX_BRIDGE_LINE_CHARS) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function parseBridgeMessage(line: string): BridgeMessage | undefined {
  return parseLine(bridgeMessageSchema, line);
}

export function parseBridgeRequest(line: string): BridgeRequest | undefined {
  return parseLine(bridgeRequestSchema, line);
}
