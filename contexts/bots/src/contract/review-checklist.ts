// What the Bot found for each item of a checklist, in the words of a Review card.
import type { ChecklistCheck, DeliveryEvidence } from "./delivery-evidence.ts";
import type { LocalTask, TaskDeliveryRevision } from "./local-tasks.ts";
import type { ChecklistItemView } from "./review-view.ts";

type Unidentified<Item> = Item extends unknown ? Omit<Item, "id"> : never;

/** A command that is longer, or has more lines, is cut in the card. */
const WHOLE_COMMAND = 160;

function cutCommand(command: string): { readonly text: string; readonly cut: boolean } {
  const trimmed = command.trim();
  const [first = ""] = trimmed.split("\n");
  const text = first.slice(0, WHOLE_COMMAND).trimEnd();
  return text === trimmed ? { text, cut: false } : { text: `${text}\u2026`, cut: true };
}

/** The items of the checklist with what the Bot found in this revision. */
export function checklistItems(
  task: LocalTask,
  revision: TaskDeliveryRevision,
): readonly ChecklistItemView[] {
  const attempt = task.attempts.find(({ id }) => id === revision.attemptId);
  const evidence = attempt?.evidence;
  const checks = evidence?.checks ?? [];
  const checked = new Set(checks.map(({ item }) => item));
  const added = task.checklist.filter((item) => !checked.has(item));
  const older = attempt !== undefined && attempt.requirementsVersion < task.requirementsVersion;
  const late = older && checks.length > 0 ? "You added this after the work started." : undefined;
  const items = [
    ...checks.map((check, index) => checkView(check, checks.slice(0, index))),
    ...added.map((text) => notVerified(text, late)),
  ];
  return items.map((item, index): ChecklistItemView => {
    const id = String(index);
    if (item.verdict !== "not_verified") return Object.assign(item, { id });
    // What an earlier revision proved is worth knowing, and it proves nothing about this one.
    const before = metBefore(task, revision, item.text);
    const reason =
      before === undefined
        ? item.reason
        : [`Verified in r${before}, not repeated`, item.reason].filter(Boolean).join(" \u00b7 ");
    return Object.assign(item, {
      id,
      ...(reason && { reason }),
      ...(evidence?.preview && { inPreview: true }),
    });
  });
}

/** The earlier revision that proved the item, unless a later one than that found it not met. */
function metBefore(
  { attempts, revisions }: LocalTask,
  { number }: TaskDeliveryRevision,
  item: string,
): number | undefined {
  const evidenceOf = (id: string): DeliveryEvidence | undefined =>
    attempts.find((attempt) => attempt.id === id)?.evidence;
  const last = revisions
    .filter((earlier) => earlier.number < number)
    .toSorted((a, b) => b.number - a.number)
    .flatMap((earlier) => {
      const check = evidenceOf(earlier.attemptId)?.checks.find((one) => one.item === item);
      return check && check.finding !== "not_verified"
        ? [{ finding: check.finding, number: earlier.number }]
        : [];
    })
    .at(0);
  return last?.finding === "met" ? last.number : undefined;
}

function notVerified(text: string, reason: string | undefined): Unidentified<ChecklistItemView> {
  return { text, verdict: "not_verified", ...(reason && { reason }) };
}

function checkView(
  { item, finding, note, basis }: ChecklistCheck,
  before: readonly ChecklistCheck[],
): Unidentified<ChecklistItemView> {
  if (finding === "not_verified") return notVerified(item, note);
  const command = basis?.kind === "command" ? cutCommand(basis.command) : undefined;
  // One long command can show several items. It is there in full once.
  const same = command?.cut
    ? before.find(
        (check) =>
          check.finding !== "not_verified" &&
          check.basis?.kind === "command" &&
          basis?.kind === "command" &&
          check.basis.command === basis.command,
      )
    : undefined;
  const shows =
    basis?.kind === "command"
      ? `${same ? `The same command as for \u201c${same.item}\u201d` : command?.text}: ${basis.ending}`
      : basis && `Changed file: ${basis.path}`;
  // Only a not met item may have nothing but the words of the Bot.
  const words = [shows, note].filter(Boolean).join(" \u00b7 ");
  return {
    text: item,
    verdict: finding,
    basis: words || "The Bot gave no reason.",
    ...(command?.cut && !same && basis?.kind === "command" && { wholeCommand: basis.command }),
  };
}
