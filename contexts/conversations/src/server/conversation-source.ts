import { join } from "node:path";

import {
  ANTIGRAVITY_APP,
  CLAUDE_CODE_APP,
  CODEX_APP,
  type ConversationUnavailableReason,
} from "../contract.ts";
import { chatPrompt, type ChatPrompt } from "../display/chat-permission.ts";
import { connectBridge } from "./bridge-feed.ts";
import { bridgeAgentFor } from "./bridge-protocol.ts";
import { startClaudeFeed } from "./claude-feed.ts";
import { claudePermissionPath } from "./claude-permission.ts";
import { resolveClaudeConversation } from "./claude-session.ts";
import { startCodexFeed } from "./codex-feed.ts";
import { codexReportPath, resolveCodexConversation } from "./codex-session.ts";
import type {
  ConversationChannelSessionOptions,
  ConversationTerminalFacts,
  Opening,
} from "./conversation-channel-session-types.ts";

type SourceOptions = Pick<
  ConversationChannelSessionOptions,
  "claudeHome" | "codexReports" | "bridges"
>;

/** How to find and follow the conversation of the agent in a terminal, or why Chat cannot. */
export function conversationSource(
  facts: ConversationTerminalFacts,
  options: SourceOptions,
): { readonly reason: ConversationUnavailableReason } | { readonly open: () => Promise<Opening> } {
  const { pid } = facts;
  const { claudeHome } = options;
  if (facts.app === CLAUDE_CODE_APP) {
    if (pid === undefined) return { reason: "no_foreground_process" };
    return {
      open: async () => {
        const resolved = await resolveClaudeConversation({ claudeHome, pid });
        if (!resolved.ok) return resolved;
        const permissionPath =
          options.codexReports && facts.claudeChat
            ? claudePermissionPath(options.codexReports, facts.claudeChat)
            : undefined;
        return {
          ok: true,
          start: (callbacks) =>
            startClaudeFeed({ claudeHome, permissionPath, ...resolved, ...callbacks }),
        };
      },
    };
  }
  if (facts.app === CODEX_APP) {
    const reportPath =
      options.codexReports && facts.codexChat
        ? codexReportPath(options.codexReports, facts.codexChat)
        : undefined;
    if (!reportPath) return { reason: "not_launched_by_sigo" };
    return {
      open: async () => {
        const resolved = await resolveCodexConversation(reportPath);
        if (!resolved.ok) return resolved;
        return {
          ok: true,
          start: (callbacks) => startCodexFeed({ reportPath, ...resolved, ...callbacks }),
        };
      },
    };
  }
  if (bridgeAgentFor(facts.app)) {
    if (!options.bridges || pid === undefined) return { reason: "not_launched_by_sigo" };
    // The bridge listens once it knows whether there is a conversation; until then (or if it stops answering) there
    // is none to show yet, and the terminal is checked again.
    const socketPath = join(options.bridges, `${pid}.sock`);
    return {
      open: async () =>
        (await connectBridge(socketPath).catch(() => undefined)) ?? {
          ok: false,
          reason: "no_session_for_pid",
        },
    };
  }
  // The agent's own TUI, started without the bridge: nothing names its conversation.
  if (facts.app === ANTIGRAVITY_APP) return { reason: "not_launched_by_sigo" };
  return { reason: "unsupported_agent" };
}

/**
 * What the agent in a terminal asks, read once from its conversation as Chat's card shows it: how a Bot reads its
 * run's prompt, with the options and keys Chat offers (decision 0141). Undefined when there is no conversation to read.
 */
export async function readConversationPrompt(
  facts: ConversationTerminalFacts,
  options: SourceOptions & { readonly latestCount: number },
  blocked: Parameters<typeof chatPrompt>[1],
): Promise<ChatPrompt | undefined> {
  const source = conversationSource(facts, options);
  if (!("open" in source)) return undefined;
  const opened = await source.open().catch(() => undefined);
  if (!opened?.ok) return undefined;
  const feed = await opened
    .start({
      latestCount: options.latestCount,
      pollMs: 60_000,
      onEntries: () => undefined,
      onUnreadable: () => undefined,
      onConfig: () => undefined,
      type: async () => "unavailable",
    })
    .catch(() => undefined);
  if (!feed) return undefined;
  feed.stop();
  return feed.unreadable ? undefined : chatPrompt(feed.opening.entries, blocked);
}
