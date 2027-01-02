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

/** `2 of 3 met`. */
export function countMetFindings(findings: readonly { readonly finding: TaskFinding }[]): string {
  const met = findings.filter(({ finding }) => finding === "met").length;
  return `${String(met)} of ${String(findings.length)} met`;
}

/**
 * What `Accept` includes that is not shown to be done, by kind: `1 not met, 1 check failed`. Without any it says that
 * all is met, and it is empty when there was nothing to answer.
 */
export function describeDeliveryRisk({
  findings,
  checks,
}: {
  readonly findings: readonly { readonly finding: TaskFinding }[];
  readonly checks: readonly { readonly result: "passed" | "failed" | "skipped" }[];
}): string {
  const finding = (kind: TaskFinding) => findings.filter((it) => it.finding === kind).length;
  const check = (kind: "failed" | "skipped") => checks.filter((it) => it.result === kind).length;
  const risks = (
    [
      [finding("not_met"), "not met"],
      [finding("not_verified"), "not verified"],
      [check("failed"), check("failed") === 1 ? "check failed" : "checks failed"],
      [check("skipped"), check("skipped") === 1 ? "check skipped" : "checks skipped"],
    ] as const
  ).filter(([count]) => count > 0);
  if (risks.length > 0)
    return risks.map(([count, words]) => `${String(count)} ${words}`).join(", ");
  if (findings.length === 0) return "";
  return findings.length === 1 ? "The one item is met" : `All ${String(findings.length)} met`;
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
