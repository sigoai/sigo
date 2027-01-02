import { z } from "zod";

// How far the result of a Task is (ADR-0132). A Delivery revision is what an agent put before a person;
// everything here is derived from the newest one and the Task.

export const TASK_DELIVERY_STATES = ["open", "accepted", "changes_requested"] as const;
export type TaskDeliveryState = (typeof TASK_DELIVERY_STATES)[number];

/** The newest Delivery revision, as every list needs it. The revision itself is a row of its own. */
export const taskDeliverySummarySchema: z.ZodObject<{
  revision: z.ZodNumber;
  state: z.ZodEnum<{ open: "open"; accepted: "accepted"; changes_requested: "changes_requested" }>;
  unmet: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  revision: z.number().int().positive(),
  /** `open` until a person decides. It stays so while the Task is closed without a decision. */
  state: z.enum(TASK_DELIVERY_STATES),
  /** Items that are not met or not verified. Absent in rows from before the Service counted them. */
  unmet: z.number().int().nonnegative().optional(),
});
export type TaskDeliverySummary = z.infer<typeof taskDeliverySummarySchema>;

export const TASK_FINDINGS = ["met", "not_met", "not_verified"] as const;
export type TaskFinding = (typeof TASK_FINDINGS)[number];

export const TASK_FINDING_LABELS: Readonly<Record<TaskFinding, string>> = {
  met: "Met",
  not_met: "Not met",
  not_verified: "Not verified",
};

const FINDING_ORDER: Readonly<Record<TaskFinding, number>> = {
  not_met: 0,
  not_verified: 1,
  met: 2,
};

/** What is not met or not verified comes first; items of one kind keep the order of the checklist. */
export function orderTaskFindings<T extends { readonly finding: TaskFinding }>(
  findings: readonly T[],
): readonly T[] {
  return findings.toSorted((a, b) => FINDING_ORDER[a.finding] - FINDING_ORDER[b.finding]);
}

function countOf(count: number, total: number, words: string): string {
  return `${String(count)} of ${String(total)} items ${count === 1 ? "is" : "are"} ${words}`;
}

/** What `Accept` includes that is not shown to be done. Empty when every item is met. */
export function describeUnmetFindings(
  findings: readonly { readonly finding: TaskFinding }[],
): string {
  const count = (finding: TaskFinding) => findings.filter((it) => it.finding === finding).length;
  const notMet = count("not_met");
  const notVerified = count("not_verified");
  const total = findings.length;
  if (notMet > 0 && notVerified > 0)
    return `${countOf(notMet, total, "not met")}, and ${String(notVerified)} not verified`;
  if (notMet > 0) return countOf(notMet, total, "not met");
  return notVerified > 0 ? countOf(notVerified, total, "not verified") : "";
}

const ITEM = /^[-*+]\s+\[[ xX]\] (.*)$/u;

/**
 * The items of the Acceptance checklist. A tick says nothing, and code is not a checklist.
 * `contexts/tasks/fixtures/checklists.json` holds the cases that this and `TaskDescription::checklist`
 * in Rust both have to pass, because the agent answers the items that Rust read.
 */
export function readTaskChecklist(descriptionMarkdown: string): readonly string[] {
  const items: string[] = [];
  let fence: string | undefined;
  for (const raw of descriptionMarkdown.split("\n")) {
    const line = raw.trim();
    const marker = ["```", "~~~"].find((it) => line.startsWith(it));
    if (marker !== undefined) {
      if (fence === undefined) fence = marker;
      else if (fence === marker) fence = undefined;
      continue;
    }
    const item = fence === undefined ? ITEM.exec(line)?.[1]?.trim() : undefined;
    if (item) items.push(item);
  }
  return items;
}

const sameWords = (text: string) => text.split(/\s+/u).filter(Boolean).join(" ");

/** Whether the checklist is another one than the agent was given when it reported. */
export function hasTaskChecklistChanged(
  descriptionMarkdown: string,
  findings: readonly { readonly item: string }[],
): boolean {
  const now = readTaskChecklist(descriptionMarkdown).map(sameWords);
  return (
    now.length !== findings.length ||
    now.some((item, index) => item !== sameWords(findings[index]?.item ?? ""))
  );
}
