import {
  estimateTokens,
  hasUntrustedContentWrapper,
  type BrainPromptSection,
  type CompactionMirrorRecord,
} from "@sigo/bot-tooling";

import {
  ROUTINE_VIEW_OUTPUT_LIMIT,
  type RoutineOutputRecord,
  type RoutineSummary,
} from "../contract.ts";

export interface ActiveDecisionSummary {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly taskNumber?: number | undefined;
  readonly createdAt: number;
}

export interface RecentUserMessageSummary {
  readonly seq: number;
  readonly text: string;
  readonly createdAt: number;
}

export interface RoutineViewInput {
  readonly routine: RoutineSummary;
  readonly soul?: string | undefined;
  readonly memory?: string | undefined;
  readonly compactionMirror?: CompactionMirrorRecord | undefined;
  readonly activeDecisions: readonly ActiveDecisionSummary[];
  readonly recentUserMessages: readonly RecentUserMessageSummary[];
  readonly recentRoutineOutputs: readonly RoutineOutputRecord[];
  readonly skillCatalogPrompt?: string | undefined;
  readonly triggerSummary: string;
  readonly triggerInput: string;
  readonly tainted?: boolean | undefined;
  /** Maximum approximate token budget for assembled `RoutineView` sections (default 6000). */
  readonly maxTokens?: number | undefined;
}

export interface RoutineViewResult {
  readonly sections: readonly BrainPromptSection[];
  readonly promptText: string;
  readonly estimatedTokens: number;
  readonly tainted: boolean;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 16))}\n[...truncated]`;
}

function formatCompactionMirror(mirror: CompactionMirrorRecord): string {
  const lines: string[] = [];
  if (mirror.summary.trim().length > 0) {
    lines.push("Rolling summary:", mirror.summary.trim());
  }
  if (mirror.constraints.length > 0) {
    lines.push("", "Verified ConstraintLedger:");
    for (const entry of mirror.constraints) {
      lines.push(`- ${entry.text} (source: "${entry.sourceQuote}")`);
    }
  }
  return lines.join("\n").trim();
}

function formatActiveDecisions(decisions: readonly ActiveDecisionSummary[]): string {
  if (decisions.length === 0) return "";
  return decisions
    .slice(0, 12)
    .map((item) => {
      const taskPrefix = item.taskNumber !== undefined ? `#${item.taskNumber} ` : "";
      return `- [${item.kind}] ${taskPrefix}${item.title} (card ${item.id})`;
    })
    .join("\n");
}

function formatRecentUserMessages(messages: readonly RecentUserMessageSummary[]): string {
  if (messages.length === 0) return "";
  // Keep up to the 8 most recent user messages since last compaction, bounded in length.
  return messages
    .slice(-8)
    .map((msg) => `- [seq ${msg.seq}] ${truncateText(msg.text.trim(), 400)}`)
    .join("\n");
}

function formatRoutineOutputs(outputs: readonly RoutineOutputRecord[]): string {
  if (outputs.length === 0) return "";
  // Strictly cap to the last 3 outputs of the same Routine (SIGO-377).
  return outputs
    .slice(0, ROUTINE_VIEW_OUTPUT_LIMIT)
    .map(
      (out, idx) =>
        `#${idx + 1} (${new Date(out.createdAt).toISOString()} · ${out.triggerSummary}):\n${truncateText(out.outputText.trim(), 600)}`,
    )
    .join("\n\n");
}

/**
 * Assemble the bounded `RoutineView` narrow context for a Routine-triggered `BotTurn` (SIGO-377):
 * 1. Bot `Soul` (`SOUL.md`)
 * 2. `BotMemory` (`MEMORY.md`)
 * 3. Rolling compaction summary + verified `ConstraintLedger`
 * 4. Active decision ledger (pending `DecisionCard`s)
 * 5. Recent user messages since last compaction
 * 6. Last 3 outputs of the same Routine
 * 7. `SkillCatalog`
 * 8. Routine task instructions + trigger input (preserving untrusted content wrapper)
 */
export function buildRoutineView(input: RoutineViewInput): RoutineViewResult {
  const maxTokens = input.maxTokens ?? 6_000;
  const sections: BrainPromptSection[] = [];
  let usedTokens = 0;

  function addSection(key: string, rawContent: string, maxChars: number): void {
    const trimmed = rawContent.trim();
    if (!trimmed) return;
    const bounded = truncateText(trimmed, maxChars);
    const tokens = estimateTokens(bounded);
    if (usedTokens + tokens > maxTokens) {
      const remainingChars = Math.max(0, (maxTokens - usedTokens) * 4);
      if (remainingChars < 64) return;
      const shrunk = truncateText(bounded, remainingChars);
      sections.push({ key, content: shrunk });
      usedTokens += estimateTokens(shrunk);
      return;
    }
    sections.push({ key, content: bounded });
    usedTokens += tokens;
  }

  if (input.soul) addSection("soul", input.soul, 4_000);
  if (input.memory) addSection("memory", input.memory, 3_000);
  if (input.compactionMirror) {
    addSection("compaction_mirror", formatCompactionMirror(input.compactionMirror), 3_000);
  }
  const activeDecisionsText = formatActiveDecisions(input.activeDecisions);
  if (activeDecisionsText) {
    addSection("active_decisions", activeDecisionsText, 1_800);
  }
  const recentUsersText = formatRecentUserMessages(input.recentUserMessages);
  if (recentUsersText) {
    addSection("recent_user_messages", recentUsersText, 2_400);
  }
  const routineHistoryText = formatRoutineOutputs(input.recentRoutineOutputs);
  if (routineHistoryText) {
    addSection("routine_history", routineHistoryText, 2_400);
  }
  if (input.skillCatalogPrompt) {
    addSection("skill_catalog", input.skillCatalogPrompt, 2_400);
  }

  const promptText = [
    `[Routine triggered: ${input.routine.name} (${input.routine.trigger.kind})]`,
    `Trigger summary: ${input.triggerSummary}`,
    "",
    "Task instructions:",
    input.routine.instructions.trim(),
    "",
    "Trigger input:",
    input.triggerInput.trim(),
  ].join("\n");

  const tainted = input.tainted === true || hasUntrustedContentWrapper(promptText);
  const totalTokens = usedTokens + estimateTokens(promptText);

  return {
    sections,
    promptText,
    estimatedTokens: totalTokens,
    tainted,
  };
}
