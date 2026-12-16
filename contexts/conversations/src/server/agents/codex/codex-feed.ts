import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type {
  ConversationConfigFailure,
  ConversationConfigOption,
  ConversationEntry,
  ConversationSendFailure,
} from "../../../contract.ts";
import { configOutcome, followAgentSettings, offered } from "../../agent-settings.ts";
import type { AgentControls, ConversationFeed } from "../../conversation-channel-session-types.ts";
import { latestWithinBudget } from "../../frame-budget.ts";
import { startTranscriptTail, type TranscriptTail } from "../../transcript-tail.ts";
import { codexPermissionPath } from "./codex-hook.ts";
import { readCodexPermission } from "./codex-permission.ts";
import { codexLineParser } from "./codex-rollout.ts";
import { codexBaseHistory, readCodexReport, resolveCodexConversation } from "./codex-session.ts";
import {
  codexSettingCommand,
  codexSettings,
  codexDefaults,
  codexSettingsReader,
  type CodexCurrent,
} from "./codex-settings.ts";

// One open Chat's view of Codex (ADR-0012): the rollout of the conversation it is in, followed when its hook reports
// another (`/new`, `/clear`, resume, fork; only once the next message is submitted), and earlier history paged on
// demand. A paginated fork's history starts in its parent's rollout.

async function startRollout(
  transcriptPath: string,
  onEntries: (entries: readonly ConversationEntry[]) => void,
  onUnreadable: () => void,
  onAppend: () => void,
): Promise<{ readonly history: readonly ConversationEntry[]; readonly tail: TranscriptTail }> {
  const base = await codexBaseHistory(transcriptPath);
  const tail = await startTranscriptTail(transcriptPath, onEntries, {
    parse: codexLineParser(),
    onUnreadable,
    onAppend,
  });
  return { history: [...base, ...tail.initial], tail };
}

interface CodexControlOptions {
  /** Codex's model, effort or permissions changed (decision 0114). */
  readonly onConfig: (options: readonly ConversationConfigOption[]) => void;
  /** Types a command into Codex's input, as a Chat message goes. */
  readonly type: (text: string) => Promise<"sent" | ConversationSendFailure>;
}

export interface CodexControls extends AgentControls {
  follow(path: string): Promise<void>;
}

/** Codex accepts the same commands before the SessionStart hook has reported a rollout. */
export function codexControls(options: CodexControlOptions): CodexControls {
  let transcriptPath: string | undefined;
  const codexCurrent = codexSettingsReader();
  const read = async (): Promise<CodexCurrent> => {
    const recorded = transcriptPath ? await codexCurrent(transcriptPath) : {};
    return recorded.seen === undefined ? codexDefaults(transcriptPath) : recorded;
  };
  // What Chat last sent, shown until a settings record newer than the ones it was sent after says what Codex runs with.
  let sent: { readonly after: number | undefined; readonly next: CodexCurrent } | undefined;
  const settings = followAgentSettings(async () => {
    const recorded = await read();
    if (sent && recorded.seen !== sent.after) sent = undefined;
    return codexSettings(transcriptPath, sent?.next ?? recorded);
  }, options.onConfig);
  // A model change depends on the previous effort, and an effort change on the previous model.
  let changes: Promise<unknown> = Promise.resolve();
  return {
    refresh: () => settings.refresh(),
    follow(path: string) {
      transcriptPath = path;
      sent = undefined;
      return settings.refresh();
    },
    config: () => settings.current(),
    setConfig(configId, value) {
      const path = transcriptPath;
      const next = changes.then(async (): Promise<"set" | ConversationConfigFailure> => {
        if (path !== transcriptPath) return "not_open";
        if (!offered(settings.current(), configId, value)) return "failed";
        const recorded = await read();
        const shown = sent && recorded.seen === sent.after ? sent.next : recorded;
        const change = await codexSettingCommand(path, shown, configId, value);
        if (!change) return "failed";
        if (path !== transcriptPath) return "not_open";
        const outcome = configOutcome(await options.type(change.command));
        if (outcome !== "set" || path !== transcriptPath) return outcome;
        sent = { after: recorded.seen, next: change.next };
        await settings.refresh();
        return "set";
      });
      changes = next.catch(() => undefined);
      return next;
    },
  };
}

const REPORT_POLL_MS = 1000;

export async function startCodexFeed(
  options: CodexControlOptions & {
    /** The terminal's hook report, rewritten on every conversation switch. */
    readonly reportPath: string;
    readonly sessionId: string;
    readonly transcriptPath: string;
    readonly latestCount: number;
    /** How often a reported rollout that cannot be read yet is looked for again. */
    readonly pollMs: number;
    readonly onEntries: (entries: readonly ConversationEntry[]) => void;
    readonly onUnreadable: () => void;
  },
): Promise<ConversationFeed> {
  const { reportPath, latestCount, pollMs, onUnreadable, onEntries } = options;
  let stopped = false;
  let current = options.sessionId;
  const controls = codexControls({
    onConfig: options.onConfig,
    type: async (text) => (stopped ? "not_open" : options.type(text)),
  });
  // Codex can write settings without a message. Start following the rollout before taking the first snapshot.
  const onAppend = () => void controls.refresh();
  const opened = await startRollout(options.transcriptPath, onEntries, onUnreadable, onAppend);
  await controls.follow(options.transcriptPath);
  let tail: TranscriptTail | undefined = opened.tail;
  const { history } = opened;
  const latest = latestWithinBudget(history, latestCount);
  let from = history.length - latest.length;
  let switches = 0;
  // What Codex last asked permission for (decision 0131): its hook's report, beside the SessionStart one.
  const permissionPath = codexPermissionPath(reportPath);
  const asked = await readCodexPermission(permissionPath, current);
  let askedAt = asked?.at;
  const last = history.at(-1)?.at;
  // A report older than the rollout's end was answered; Chat decides whether a newer one is still waiting.
  const pending = asked && !(last && Date.parse(last) > Date.parse(asked.at ?? "")) ? [asked] : [];

  /** Starts following conversation `target` once its rollout reads, unless Codex has moved on by then. */
  async function follow(target: string): Promise<void> {
    for (;;) {
      const resolved = await resolveCodexConversation(reportPath);
      if (stopped || current !== target) return;
      if (resolved.ok && resolved.sessionId === target) {
        const next = await startRollout(resolved.transcriptPath, onEntries, onUnreadable, onAppend);
        if (stopped || current !== target) return next.tail.stop();
        tail = next.tail;
        void controls.follow(resolved.transcriptPath);
        if (next.tail.unreadable) return onUnreadable();
        if (next.history.length > 0) onEntries(latestWithinBudget(next.history, latestCount));
        return;
      }
      await sleep(pollMs);
    }
  }

  let checking = Promise.resolve();
  /** Re-reads the reports: a new permission request is added; another conversation id means Codex switched. */
  const check = (): void => {
    checking = checking.then(async () => {
      if (stopped) return;
      const permission = await readCodexPermission(permissionPath, current);
      if (!stopped && permission && permission.at !== askedAt) {
        askedAt = permission.at;
        onEntries([permission]);
      }
      const report = await readCodexReport(reportPath);
      if (stopped || !report || report.sessionId === current) return;
      current = report.sessionId;
      tail?.stop();
      tail = undefined;
      switches += 1;
      const at = new Date().toISOString();
      onEntries([{ id: `new-conversation-${switches}`, kind: "new_conversation", text: "", at }]);
      void follow(current).catch(() => undefined);
    });
    // A failed read is retried on the next change.
    checking = checking.catch(() => undefined);
  };
  // The hook writes the report beside it and renames it in, so the folder is watched.
  const names = new Set([basename(reportPath), basename(permissionPath)]);
  const watcher: FSWatcher = watch(dirname(reportPath), (_event, changed) => {
    if (changed === null || names.has(changed)) check();
  });
  watcher.on("error", () => watcher.close());
  // A folder watch can miss the rename (macOS drops events), so the report is also read every second.
  const polling = setInterval(check, REPORT_POLL_MS);

  return {
    unreadable: opened.tail.unreadable,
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
    config: controls.config,
    setConfig: controls.setConfig,
    stop() {
      stopped = true;
      tail?.stop();
      watcher.close();
      clearInterval(polling);
    },
  };
}
