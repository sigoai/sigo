import { watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { ConversationEntry } from "../contract.ts";
import type { ConversationFeed } from "./claude-feed.ts";
import { codexLineParser } from "./codex-rollout.ts";
import { codexBaseHistory, readCodexReport, resolveCodexConversation } from "./codex-session.ts";
import { latestWithinBudget } from "./frame-budget.ts";
import { startTranscriptTail, type TranscriptTail } from "./transcript-tail.ts";

// One open Chat's view of Codex (ADR-0012): the rollout of the conversation it is in, followed when its hook reports
// another (`/new`, `/clear`, resume, fork; only once the next message is submitted), and earlier history paged on
// demand. A paginated fork's history starts in its parent's rollout.

async function startRollout(
  transcriptPath: string,
  onEntries: (entries: readonly ConversationEntry[]) => void,
  onUnreadable: () => void,
): Promise<{ readonly history: readonly ConversationEntry[]; readonly tail: TranscriptTail }> {
  const base = await codexBaseHistory(transcriptPath);
  const tail = await startTranscriptTail(transcriptPath, onEntries, {
    parse: codexLineParser(),
    onUnreadable,
  });
  return { history: [...base, ...tail.initial], tail };
}

const REPORT_POLL_MS = 1000;

export async function startCodexFeed(options: {
  /** The terminal's hook report, rewritten on every conversation switch. */
  readonly reportPath: string;
  readonly sessionId: string;
  readonly transcriptPath: string;
  readonly latestCount: number;
  /** How often a reported rollout that cannot be read yet is looked for again. */
  readonly pollMs: number;
  readonly onEntries: (entries: readonly ConversationEntry[]) => void;
  readonly onUnreadable: () => void;
}): Promise<ConversationFeed> {
  const { reportPath, latestCount, pollMs, onEntries, onUnreadable } = options;
  let stopped = false;
  let current = options.sessionId;
  const opened = await startRollout(options.transcriptPath, onEntries, onUnreadable);
  let tail: TranscriptTail | undefined = opened.tail;
  const { history } = opened;
  const latest = latestWithinBudget(history, latestCount);
  let from = history.length - latest.length;
  let switches = 0;

  /** Starts following conversation `target` once its rollout reads, unless Codex has moved on by then. */
  async function follow(target: string): Promise<void> {
    for (;;) {
      const resolved = await resolveCodexConversation(reportPath);
      if (stopped || current !== target) return;
      if (resolved.ok && resolved.sessionId === target) {
        const next = await startRollout(resolved.transcriptPath, onEntries, onUnreadable);
        if (stopped || current !== target) return next.tail.stop();
        tail = next.tail;
        if (next.tail.unreadable) return onUnreadable();
        if (next.history.length > 0) onEntries(latestWithinBudget(next.history, latestCount));
        return;
      }
      await sleep(pollMs);
    }
  }

  let checking = Promise.resolve();
  /** Re-reads the report; another conversation id means Codex switched. */
  const check = (): void => {
    checking = checking.then(async () => {
      if (stopped) return;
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
  const name = basename(reportPath);
  const watcher: FSWatcher = watch(dirname(reportPath), (_event, changed) => {
    if (changed === null || changed === name) check();
  });
  watcher.on("error", () => watcher.close());
  // A folder watch can miss the rename (macOS drops events), so the report is also read every second.
  const polling = setInterval(check, REPORT_POLL_MS);

  return {
    unreadable: opened.tail.unreadable,
    opening: { conversationId: options.sessionId, entries: latest, more: from > 0 },
    older(count) {
      const page = latestWithinBudget(history.slice(0, from), count);
      from -= page.length;
      return { entries: page, more: from > 0 };
    },
    stop() {
      stopped = true;
      tail?.stop();
      watcher.close();
      clearInterval(polling);
    },
  };
}
