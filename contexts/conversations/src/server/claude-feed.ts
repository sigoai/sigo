import { watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { TerminalImageType } from "@sigo/terminals/contract";

import type {
  ConversationCommand,
  ConversationConfigFailure,
  ConversationConfigOption,
  ConversationEntry,
  ConversationSendFailure,
  ConversationStopFailure,
} from "../contract.ts";
import { configOutcome, followAgentSettings, offered } from "./agent-settings.ts";
import { readClaudePermission } from "./claude-permission.ts";
import { findClaudeTranscript, readClaudeSessionFile } from "./claude-session.ts";
import {
  claudeSettingCommand,
  claudeSettings,
  claudeSettingsReader,
  type ClaudeCurrent,
} from "./claude-settings.ts";
import { startConversationTail } from "./claude-subagents.ts";
import { latestWithinBudget } from "./frame-budget.ts";
import type { ChatImageOutcome } from "./image-uploads.ts";
import type { TranscriptTail } from "./transcript-tail.ts";

// One open Chat's view of Claude Code (ADR-0012): the transcript of the conversation the agent is in, followed when
// `/clear` or resume moves it to another, and the earlier history of the first conversation shown, paged on demand.

export interface ConversationFeed {
  /** The transcript already kept failing to parse: Chat cannot show it (ADR-0012 fail safe). */
  readonly unreadable: boolean;
  /** What Chat opens with: the conversation, its latest entries, and whether earlier ones exist. */
  readonly opening: {
    readonly conversationId: string;
    readonly entries: readonly ConversationEntry[];
    readonly more: boolean;
  };
  /** The entries just before the earliest sent, newest that fit first; `more` while earlier ones remain. */
  older(count: number): { readonly entries: readonly ConversationEntry[]; readonly more: boolean };
  /** Hands a composer message to the agent directly (a Chat bridge); without it, messages are typed into the terminal. */
  send?(text: string): Promise<"sent" | ConversationSendFailure>;
  /** The agent's slash commands as it reported them (a Chat bridge); without it, Claude Code's are listed. */
  commands?(): readonly ConversationCommand[];
  /**
   * The agent's settings: what a Chat bridge's agent reports (ACP config options), or what Claude Code and Codex keep
   * (decision 0114); without it, Chat shows none.
   */
  config?(): readonly ConversationConfigOption[];
  setConfig?(configId: string, value: string): Promise<"set" | ConversationConfigFailure>;
  /** Stops the agent's turn itself (a Chat bridge cancels it through ACP); without it, core presses the stop key. */
  stopTurn?(): Promise<"stopped" | ConversationStopFailure>;
  /**
   * Hands a pasted image to the agent directly (a Chat bridge whose agent takes images), answering with what stands for
   * it in a message; without it, images are saved next to the terminal (ADR-0027).
   */
  attachImage?(type: TerminalImageType, bytes: Uint8Array): Promise<ChatImageOutcome>;
  /** The agent takes no images (a Chat bridge whose agent does not declare image input). */
  readonly refusesImages?: true | undefined;
  stop(): void;
}

/** An agent's settings offered before its first message, while it has no conversation to follow yet. */
export interface AgentControls extends Required<Pick<ConversationFeed, "config" | "setConfig">> {
  refresh(): Promise<void>;
}

/** Claude Code takes `/model` and `/effort` before its first message too, while it has no transcript. */
export function claudeControls(options: {
  readonly claudeHome: string;
  readonly onConfig: (options: readonly ConversationConfigOption[]) => void;
  readonly type: (text: string) => Promise<"sent" | ConversationSendFailure>;
}): AgentControls {
  // `/effort` lasts for this session only, so what Chat sent shows until the transcript names it.
  let sent: ClaudeCurrent = {};
  const settings = followAgentSettings(
    () => claudeSettings(options.claudeHome, sent),
    options.onConfig,
  );
  return {
    refresh: () => settings.refresh(),
    config: () => settings.current(),
    async setConfig(configId, value) {
      const command = offered(settings.current(), configId, value)
        ? claudeSettingCommand(configId, value)
        : undefined;
      if (!command) return "failed";
      const outcome = configOutcome(await options.type(command));
      if (outcome !== "set") return outcome;
      // A new model runs with the effort saved for it.
      sent = configId === "model" ? { model: value } : { ...sent, effort: value };
      await settings.refresh();
      return "set";
    },
  };
}

/**
 * Tails the transcript of `sessionId`, which Claude Code running as `pid` is in, and watches its session file. When
 * the session moves to another conversation, `onEntries` gets a `new_conversation` entry, then that conversation's
 * latest entries once Claude has written its transcript (on its first message), then what it appends.
 */
export async function startClaudeFeed(options: {
  readonly claudeHome: string;
  readonly pid: number;
  readonly sessionId: string;
  readonly transcriptPath: string;
  readonly latestCount: number;
  /** How often a new conversation's transcript is looked for until Claude writes it. */
  readonly pollMs: number;
  readonly onEntries: (entries: readonly ConversationEntry[]) => void;
  /** The conversation followed turned unreadable after the feed started; nothing more streams. */
  readonly onUnreadable: () => void;
  /** Claude Code's model or effort changed (decision 0114). */
  readonly onConfig: (options: readonly ConversationConfigOption[]) => void;
  /** Types a command into Claude Code's input, as a Chat message goes. */
  readonly type: (text: string) => Promise<"sent" | ConversationSendFailure>;
  /** Where the PermissionRequest hook Sigo launched it with reports (decision 0141); absent when Sigo did not. */
  readonly permissionPath?: string | undefined;
}): Promise<ConversationFeed> {
  const { claudeHome, pid, latestCount, pollMs, onUnreadable } = options;
  let stopped = false;
  let current = options.sessionId;
  let transcriptPath = options.transcriptPath;
  // The record names each reply's model and confirms `/model` and `/effort` at once, so it is read again as it grows.
  const claudeCurrent = claudeSettingsReader();
  const settings = followAgentSettings(
    async () => claudeSettings(claudeHome, await claudeCurrent(transcriptPath)),
    options.onConfig,
  );
  const onEntries = (entries: readonly ConversationEntry[]): void => {
    options.onEntries(entries);
    void settings.refresh();
  };
  let tail: TranscriptTail | undefined = await startConversationTail(
    options.transcriptPath,
    onEntries,
    pollMs,
    onUnreadable,
  );
  await settings.refresh();
  // The first conversation's history when Chat opened; `from` is the earliest entry of it sent so far.
  const history = tail.initial;
  const latest = latestWithinBudget(history, latestCount);
  let from = history.length - latest.length;
  let switches = 0;
  // What Claude Code last asked permission for (decision 0141): a report older than the transcript's end was answered.
  const { permissionPath } = options;
  const asked = permissionPath ? await readClaudePermission(permissionPath, current) : undefined;
  let askedAt = asked?.at;
  const last = history.at(-1)?.at;
  const pending = asked && !(last && Date.parse(last) > Date.parse(asked.at ?? "")) ? [asked] : [];
  let asking = Promise.resolve();
  const checkAsked = (): void => {
    if (!permissionPath) return;
    asking = asking
      .then(async () => {
        const permission = stopped
          ? undefined
          : await readClaudePermission(permissionPath, current);
        if (stopped || !permission || permission.at === askedAt) return;
        askedAt = permission.at;
        onEntries([permission]);
      })
      .catch(() => undefined);
  };
  // The hook writes beside the report and renames it in, so the folder is watched; a watch can miss the rename (macOS
  // drops events), so it is also read every second.
  const reportWatcher =
    permissionPath &&
    watch(dirname(permissionPath), (_event, name) => {
      if (name === null || name === basename(permissionPath)) checkAsked();
    });
  if (reportWatcher) reportWatcher.on("error", () => reportWatcher.close());
  const reportPolling = permissionPath ? setInterval(checkAsked, 1_000) : undefined;

  /** Starts tailing conversation `target` once its transcript exists, unless the session has moved on by then. */
  async function tailWhenWritten(target: string): Promise<void> {
    for (;;) {
      const path = await findClaudeTranscript(claudeHome, target);
      if (stopped || current !== target) return;
      if (path) {
        const next = await startConversationTail(path, onEntries, pollMs, onUnreadable);
        if (stopped || current !== target) return next.stop();
        tail = next;
        transcriptPath = path;
        void settings.refresh();
        if (next.unreadable) return onUnreadable();
        if (next.initial.length > 0) onEntries(latestWithinBudget(next.initial, latestCount));
        return;
      }
      await sleep(pollMs);
    }
  }

  let checking = Promise.resolve();
  /** Re-reads the session file; a different conversation id means `/clear` or resume happened. */
  const check = (): void => {
    checking = checking.then(async () => {
      if (stopped) return;
      const session = await readClaudeSessionFile(claudeHome, pid);
      // A missing or half-written file is not a switch; the next write is checked again.
      if (stopped || !session.ok || session.sessionId === current) return;
      current = session.sessionId;
      tail?.stop();
      tail = undefined;
      switches += 1;
      const at = new Date().toISOString();
      onEntries([{ id: `new-conversation-${switches}`, kind: "new_conversation", text: "", at }]);
      void tailWhenWritten(current).catch(() => undefined);
    });
    // A failed read is retried on the next change.
    checking = checking.catch(() => undefined);
  };
  // Claude rewrites `sessions/<pid>.json` within a moment of a switch; the folder is watched so a replaced file counts.
  const watcher: FSWatcher = watch(join(claudeHome, "sessions"), (_event, name) => {
    if (name === null || name === `${pid}.json`) check();
  });
  // The folder going away just stops following; the open conversation keeps streaming.
  watcher.on("error", () => watcher.close());

  return {
    unreadable: tail.unreadable,
    opening: {
      conversationId: options.sessionId,
      entries: [...latest, ...pending],
      more: from > 0,
    },
    older(count) {
      const page = latestWithinBudget(history.slice(0, from), count);
      from -= page.length;
      return { entries: page, more: from > 0 };
    },
    config: () => settings.current(),
    async setConfig(configId, value) {
      // Only a choice Claude Code offers is typed into its input.
      const command = offered(settings.current(), configId, value)
        ? claudeSettingCommand(configId, value)
        : undefined;
      if (!command) return "failed";
      // Claude Code confirms in its record at once; the selector follows it from there.
      return configOutcome(await options.type(command));
    },
    stop() {
      stopped = true;
      tail?.stop();
      watcher.close();
      if (reportWatcher) reportWatcher.close();
      clearInterval(reportPolling);
    },
  };
}
