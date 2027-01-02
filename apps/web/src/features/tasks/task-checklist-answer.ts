import { markdownToProseMirrorJson, proseMirrorJsonToMarkdown } from "@sigo/collab/schema";
import {
  readTaskChecklist,
  type TaskDeliveryFinding,
  type TaskDeliveryRow,
} from "@sigo/tasks/contract";

import { parseMarkdownBlocks, type MarkdownBlock } from "./task-markdown.ts";
import { deliveryName } from "./task-result-words.ts";

// What the newest result answered about the checklist in the description (decision 0273).

export interface ChecklistAnswer {
  /** The Delivery that it came with. */
  readonly id: string;
  readonly agentName: string;
  /** `r2`. */
  readonly revision: string;
  /** In the order of the checklist, at least one. */
  readonly findings: readonly TaskDeliveryFinding[];
  /** The result was accepted, so nobody is asked to check any more. */
  readonly isSettled: boolean;
}

/**
 * Where the verdicts are: `answered` when the description has them, `changed` when its checklist has other words by
 * now, and `apart` when the description cannot show them although they fit.
 */
export type ChecklistStand = "answered" | "changed" | "apart";

export function checklistAnswerOf(
  delivery: TaskDeliveryRow | undefined,
): ChecklistAnswer | undefined {
  if (!delivery || delivery.findings.length === 0) return undefined;
  const { id, agentName, findings, decision } = delivery;
  return {
    id,
    agentName,
    revision: deliveryName(delivery),
    findings,
    isSettled: decision?.kind === "accepted",
  };
}

/** One way to write the same words: a description that was edited once is written as the editor writes it. */
export function canonicalChecklistItem(item: string): string {
  const [words = item] = readTaskChecklist(
    proseMirrorJsonToMarkdown(markdownToProseMirrorJson(`- [ ] ${item}`)),
  );
  return words.split(/\s+/u).filter(Boolean).join(" ");
}

/** Whether these are the items that the agent was given, in the same order. Both are canonical. */
export function isSameChecklist(items: readonly string[], given: readonly string[]): boolean {
  return items.length === given.length && items.every((item, index) => item === given[index]);
}

export function canonicalItems(findings: readonly TaskDeliveryFinding[]): readonly string[] {
  return findings.map(({ item }) => canonicalChecklistItem(item));
}

/** What a description that is only read does with the verdicts. */
export function markdownChecklistStand(
  blocks: readonly MarkdownBlock[],
  descriptionMarkdown: string,
  findings: readonly TaskDeliveryFinding[],
): ChecklistStand {
  const items = readTaskChecklist(descriptionMarkdown).map(canonicalChecklistItem);
  if (!isSameChecklist(items, canonicalItems(findings))) return "changed";
  const drawn = blocks.flatMap((block) => (block.kind === "checklist" ? block.items : []));
  return drawn.length === findings.length ? "answered" : "apart";
}

/** Where the verdicts are while no editor says it. */
export function checklistStandOf(
  descriptionMarkdown: string,
  findings: readonly TaskDeliveryFinding[],
): ChecklistStand {
  return markdownChecklistStand(
    parseMarkdownBlocks(descriptionMarkdown),
    descriptionMarkdown,
    findings,
  );
}
