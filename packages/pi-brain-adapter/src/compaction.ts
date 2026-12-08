import { createHash } from "node:crypto";

import type { CompactionMirrorRecord, ConstraintLedgerEntry } from "@sigo/bot-tooling";

/** Unverified candidate constraint proposed during compaction before verbatim source check. */
export interface ConstraintCandidate {
  readonly id?: string;
  readonly text: string;
  /** Exact substring expected to appear verbatim in the compacted transcript. */
  readonly sourceQuote: string;
}

/** Optional custom extractor producing candidate constraints from compacted transcript text. */
export type ConstraintCandidateExtractor = (input: {
  readonly botId: string;
  readonly transcriptText: string;
  readonly instructions?: string;
}) => readonly ConstraintCandidate[] | Promise<readonly ConstraintCandidate[]>;

const CONSTRAINT_LINE_PATTERN =
  /^\s*(?:\[User\]:\s*)?(?:CONSTRAINT|RULE|GUARDRAIL|MUST|NEVER):\s*(.+)$/i;

/** Deterministic fallback extractor scanning compacted user lines for explicit constraint markers. */
export function defaultExtractConstraintCandidates(transcriptText: string): ConstraintCandidate[] {
  const candidates: ConstraintCandidate[] = [];
  for (const rawLine of transcriptText.split("\n")) {
    const match = CONSTRAINT_LINE_PATTERN.exec(rawLine);
    const body = match?.[1]?.trim();
    if (!body) continue;
    candidates.push({
      text: body,
      sourceQuote: body,
    });
  }
  return candidates;
}

/**
 * Verbatim-verify candidate constraints against the compacted transcript text.
 * Any candidate whose `sourceQuote` does not appear verbatim in `transcriptText` is dropped,
 * preventing hallucinated rules from entering `ConstraintLedger` in `bots.sqlite`.
 */
export function verifyConstraintCandidates(
  candidates: readonly ConstraintCandidate[],
  transcriptText: string,
  now: number,
  existing: readonly ConstraintLedgerEntry[] = [],
): ConstraintLedgerEntry[] {
  const merged = new Map<string, ConstraintLedgerEntry>();
  for (const entry of existing) {
    merged.set(entry.id, entry);
  }

  for (const candidate of candidates) {
    const quote = candidate.sourceQuote.trim();
    const text = candidate.text.trim();
    if (quote.length === 0 || text.length === 0) continue;
    if (!transcriptText.includes(quote)) continue;

    const id =
      candidate.id ?? `constraint_${createHash("sha256").update(quote).digest("hex").slice(0, 12)}`;
    merged.set(id, {
      id,
      text,
      sourceQuote: quote,
      recordedAt: now,
      verified: true,
    });
  }

  return Array.from(merged.values());
}

/** Format a deterministic compaction summary containing the verified ConstraintLedger and recap. */
export function formatCompactionSummary(options: {
  readonly previousSummary?: string;
  readonly transcriptText: string;
  readonly constraints: readonly ConstraintLedgerEntry[];
  readonly instructions?: string;
}): string {
  const sections: string[] = [];

  sections.push("## Verified Constraint Ledger");
  if (options.constraints.length === 0) {
    sections.push("- (none)");
  } else {
    for (const entry of options.constraints) {
      sections.push(`- [${entry.id}] ${entry.text} (verbatim: "${entry.sourceQuote}")`);
    }
  }

  if (options.previousSummary && options.previousSummary.trim().length > 0) {
    sections.push("\n## Prior Compacted Context");
    sections.push(options.previousSummary.trim());
  }

  sections.push("\n## Compacted Transcript Recap");
  const lines = options.transcriptText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-12);
  if (lines.length === 0) {
    sections.push("- (no messages)");
  } else {
    for (const line of lines) {
      sections.push(`- ${line.length > 240 ? `${line.slice(0, 240)}...` : line}`);
    }
  }

  if (options.instructions && options.instructions.trim().length > 0) {
    sections.push(`\n## Compaction Focus\n${options.instructions.trim()}`);
  }

  return sections.join("\n");
}

/** Render a persisted `CompactionMirrorRecord` into a system prompt section for lossless rebuilds. */
export function renderCompactionMirrorSection(mirror: CompactionMirrorRecord): string {
  const lines: string[] = [`Compaction Epoch: ${mirror.compactionEpoch}`, mirror.summary];
  return lines.join("\n\n");
}
