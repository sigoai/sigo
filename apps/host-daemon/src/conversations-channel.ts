import { homedir } from "node:os";
import { join } from "node:path";

import {
  CONVERSATIONS_CHANNEL_CONTENT_TYPE,
  CONVERSATIONS_CHANNEL_PATH,
  CONVERSATIONS_CHANNEL_PROTOCOL,
  MAX_CONVERSATIONS_MESSAGE_BYTES,
  type ConversationsEndReason,
} from "@sigo/conversations/contract";
import {
  createConversationChannelSession,
  ConversationReplays,
  type ConversationChannelSession,
  type ConversationChannelTransport,
  type ConversationTerminalFacts,
} from "@sigo/conversations/server";
import type { CoreSessions } from "@sigo/environment/server";
import type { StreamRoute } from "@sigo/relay/contract";
import {
  CLAUDE_CHAT_LABEL,
  CODEX_CHAT_LABEL,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { TerminalControl } from "@sigo/terminals/server";
import { z } from "zod";

import type { MaybeAsync } from "./access-authority.ts";
import {
  authorizeObserveUpgrade,
  lostChannelReason,
  type StreamChannelRegistration,
} from "./stream-socket.ts";
import type { OpenChannel, RecordTransport } from "./terminal-data-channel.ts";
import { terminalImageExtensions } from "./terminal-data-images.ts";
import { validTerminalImage } from "./terminal-image-format.ts";
import { terminalImagePathArgument } from "./terminal-image-path.ts";
import type { WorkbenchAccess } from "./workbench.ts";

// Chat channel inside Host daemon (ADR-0012, SIGO-490): same stream-channel upgrade, Access authorization
// (observe purpose, so viewing Chat needs what viewing the terminal needs), and Relay tunnel as Files.
// Sending a message needs what typing into the terminal needs (ADR-0008: permission equals takeover).

const terminalFactsSchema = z.object({
  foreground: z.object({ pid: z.number().int().positive().nullish() }).nullish(),
  status: z.object({ app: z.string().optional(), state: z.string().optional() }).nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
});

/** What Chat needs to know of a terminal, from what core's `terminal.get` returned; undefined when it is not one. */
export function conversationTerminalFacts(
  raw: unknown,
  remoteMachine: boolean,
): ConversationTerminalFacts | undefined {
  const facts = terminalFactsSchema.safeParse(raw);
  if (!facts.success) return undefined;
  return {
    app: facts.data.status?.app,
    state: facts.data.status?.state,
    pid: facts.data.foreground?.pid ?? undefined,
    remoteMachine,
    codexChat: facts.data.labels?.[CODEX_CHAT_LABEL],
    claudeChat: facts.data.labels?.[CLAUDE_CHAT_LABEL],
  };
}

export const CONVERSATIONS_STREAM_ROUTE: StreamRoute = {
  path: CONVERSATIONS_CHANNEL_PATH,
  protocol: CONVERSATIONS_CHANNEL_PROTOCOL,
  contentType: CONVERSATIONS_CHANNEL_CONTENT_TYPE,
  maxMessageBytes: MAX_CONVERSATIONS_MESSAGE_BYTES,
};

export interface ConversationsChannelsOptions {
  readonly coreSessions: CoreSessions;
  readonly environmentId: string;
  /** Types Chat messages into terminals; omitted (tests), every send is refused. */
  readonly terminalControl?:
    | Pick<TerminalControl, "send" | "interrupt" | "answerQuestion">
    | undefined;
  readonly shuttingDown?: () => boolean;
  /** Overrides `~/.claude` (tests). */
  readonly claudeHome?: string | undefined;
  /** Folder the Codex Chat hook reports into; omitted, Codex has no Chat. */
  readonly codexReports?: string | undefined;
  /** Folder Chat bridges listen in (ADR-0012); omitted, bridge terminals have no Chat. */
  readonly chatBridges?: string | undefined;
}

export class ConversationsChannels {
  readonly #options: ConversationsChannelsOptions;
  readonly #replay = new ConversationReplays();
  readonly #sessions = new Set<ConversationChannelSession>();

  constructor(options: ConversationsChannelsOptions) {
    this.#options = options;
  }

  get size(): number {
    return this.#sessions.size;
  }

  authorize(
    access: WorkbenchAccess,
    proof: unknown,
  ): MaybeAsync<"session_required" | "invalid_request" | "invalid_proof" | undefined> {
    return authorizeObserveUpgrade(access, proof);
  }

  async #resolveTerminal(
    reference: TerminalReference,
    signal: AbortSignal,
  ): Promise<ConversationTerminalFacts | undefined> {
    if (reference.environmentId !== this.#options.environmentId) return undefined;
    const core = await this.#options.coreSessions.find(reference.coreId, signal);
    if (!core) return undefined;
    // Same lookup as the Files channel: a terminal core cannot return is reported as not found.
    const raw = await core.terminal(reference.address, signal).catch(() => undefined);
    return conversationTerminalFacts(raw, core.machine !== undefined);
  }

  open(access: WorkbenchAccess, transport: ConversationChannelTransport): OpenChannel {
    const lifetime = new AbortController();
    let cleanup: (() => void) | undefined;
    const session = createConversationChannelSession({
      transport,
      replay: { streams: this.#replay, scope: access.outputReplayScope ?? access.controlScopeId },
      claudeHome: this.#options.claudeHome ?? join(homedir(), ".claude"),
      codexReports: this.#options.codexReports,
      bridges: this.#options.chatBridges,
      mayControl: () => this.#options.terminalControl !== undefined && access.mayControl(),
      resolveTerminal: (reference, signal) => this.#resolveTerminal(reference, signal),
      send: async (reference, text, signal) => {
        const control = this.#options.terminalControl;
        if (!control || !access.mayControl()) return "forbidden";
        if (reference.environmentId !== this.#options.environmentId) return "unavailable";
        return control.send(reference, access.holder(), text, signal);
      },
      // Stop takes input like a message does (SIGO-511): core presses the agent's own stop key, no viewer or resize.
      stop: async (reference, signal) => {
        const control = this.#options.terminalControl;
        if (!control || !access.mayControl()) return "forbidden";
        if (reference.environmentId !== this.#options.environmentId) return "unavailable";
        return control.interrupt(reference, access.holder(), signal);
      },
      // An answer to a question the agent did not stop for presses keys like a message types text (decision 0131).
      answer: async (reference, keys, since, open, signal) => {
        const control = this.#options.terminalControl;
        if (!control || !access.mayControl()) return "forbidden";
        if (reference.environmentId !== this.#options.environmentId) return "unavailable";
        return control.answerQuestion(reference, access.holder(), keys, since, open, signal);
      },
      // Reading the screen is viewing the terminal, which this channel's access already allows (decision 0127).
      readScreen: async (reference, signal) => {
        if (reference.environmentId !== this.#options.environmentId) return undefined;
        const core = await this.#options.coreSessions.find(reference.coreId, signal);
        return core?.screen(reference.address, signal);
      },
      // An image pasted into the composer lands next to the terminal like terminal image paste (ADR-0027); its path
      // is only typed when the message is sent, so it needs what sending needs.
      // A Chat bridge whose agent takes images gets it instead, after the same checks.
      saveImage: async (reference, type, bytes, signal, agent) => {
        if (!this.#options.terminalControl || !access.mayControl()) return "forbidden";
        if (reference.environmentId !== this.#options.environmentId) return "unavailable";
        if (!validTerminalImage(bytes, type)) return "invalid";
        if (agent) return agent(type, bytes);
        const core = await this.#options.coreSessions.find(reference.coreId, signal);
        if (!core?.putFile) return "unavailable";
        if (!access.mayControl()) return "forbidden";
        const name = `sigo-chat.${terminalImageExtensions[type]}`;
        const file = await core.putFile(reference.address, name, bytes, signal);
        const path = file && terminalImagePathArgument(file.path, file.foreground);
        return path ? { path } : "failed";
      },
    });
    this.#sessions.add(session);
    cleanup = access.watch(lifetime);
    const stop = () => {
      cleanup?.();
      cleanup = undefined;
      this.#sessions.delete(session);
      session.close();
    };
    const onLost = () => {
      session.end(lostChannelReason(access, lifetime.signal, this.#options.shuttingDown));
      stop();
    };
    if (lifetime.signal.aborted) onLost();
    else lifetime.signal.addEventListener("abort", onLost, { once: true });
    return {
      receive: (bytes) => session.receive(bytes),
      close: () => {
        stop();
        if (!lifetime.signal.aborted) lifetime.abort();
      },
    };
  }

  closeAll(reason: ConversationsEndReason): void {
    for (const session of this.#sessions) session.end(reason);
    this.#sessions.clear();
  }
}

const encoder = new TextEncoder();

/** Chat channel over an in-process record transport (the Desktop-hosted MessagePort): one message per text frame. */
export function conversationsRecordTransport(
  transport: RecordTransport,
): ConversationChannelTransport {
  return {
    send: (text) => void transport.send(encoder.encode(text)),
    close: (reason) => transport.close(reason),
  };
}

export function conversationsChannelRegistration(
  channels: ConversationsChannels,
): StreamChannelRegistration {
  return {
    route: CONVERSATIONS_STREAM_ROUTE,
    protocolMismatchError: "conversations_protocol_mismatch",
    authorize: (access, proof) => channels.authorize(access, proof),
    open: (access, ws) => {
      const channel = channels.open(access, {
        send: (text) => ws.send(encoder.encode(text)),
        close: (reason) => ws.close(reason === "protocol_error" ? 1002 : 1000, reason),
      });
      return {
        message: (data) => channel.receive(data),
        close: () => channel.close(),
      };
    },
  };
}
