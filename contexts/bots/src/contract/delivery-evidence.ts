/** What Sigo itself saw of a result and what the Bot found in it. Paths, commands and outputs were
 * written by an agent or a tool: show them as plain text. */
export interface DeliveryEvidence {
  readonly changes: DeliveryChanges;
  /** In the order of the checklist. Empty until the Bot checked the result. */
  readonly checks: readonly ChecklistCheck[];
}

export type DeliveryChanges =
  | ({ readonly kind: "captured" } & CapturedChanges)
  | { readonly kind: "no_repository" }
  | { readonly kind: "not_captured"; readonly why: string };

export interface CapturedChanges {
  /** Only the first ones when `totalFiles` is larger. */
  readonly files: readonly ChangedFile[];
  readonly totalFiles: number;
  readonly addedLines: number;
  readonly removedLines: number;
  /** Changed, but not recorded. */
  readonly leftOut: readonly LeftOutPath[];
}

export interface LeftOutPath {
  readonly path: string;
  readonly reason: "too_large" | "nested_repository";
}

export interface ChangedFile {
  readonly path: string;
  /** Set for a renamed file. */
  readonly previousPath?: string;
  readonly kind: "added" | "modified" | "deleted" | "renamed";
  /** Unset for a file that is not text. */
  readonly lines?: { readonly added: number; readonly removed: number };
}

export type ChecklistFinding = "met" | "not_met" | "not_verified";

export interface ChecklistCheck {
  readonly item: string;
  readonly finding: ChecklistFinding;
  /** The words of the Bot. */
  readonly note?: string;
  /** What shows the finding. A met item always has one. */
  readonly basis?:
    | {
        readonly kind: "command";
        readonly command: string;
        readonly ending: string;
        readonly output: string;
      }
    | { readonly kind: "file"; readonly path: string };
}

/** The change of one file, or why it has no lines to show. */
export type DeliveryChange =
  | { readonly patch: string }
  | { readonly noPatch: "not_text" | "too_long" | "gone" };

export interface ReadDeliveryChangeRequest {
  readonly taskId: string;
  readonly attemptId: string;
  readonly path: string;
}

/** The changes of a result as one line. */
export function changesText(changes: DeliveryChanges): string {
  switch (changes.kind) {
    case "no_repository":
      return "No repository: changes not captured";
    case "not_captured":
      return `Changes not captured: ${changes.why}`;
    case "captured":
      return changes.totalFiles === 0
        ? "No changes"
        : `${changes.totalFiles} ${changes.totalFiles === 1 ? "file" : "files"} changed, +${changes.addedLines} -${changes.removedLines}`;
  }
}

export function fileText({ kind, lines, path, previousPath }: ChangedFile): string {
  const name = previousPath === undefined ? path : `${previousPath} to ${path}`;
  const size = lines ? `+${lines.added} -${lines.removed}` : "not text";
  return kind === "modified" ? `${name}, ${size}` : `${name}, ${kind}, ${size}`;
}

/** What the lists of a result leave out, one line each. */
export function missingChanges(changes: CapturedChanges): readonly string[] {
  const unlisted = changes.totalFiles - changes.files.length;
  return [
    ...(unlisted > 0 ? [`${unlisted} more changed files are not listed.`] : []),
    ...changes.leftOut.map(({ path, reason }) =>
      reason === "too_large"
        ? `Not captured: ${path} is too large.`
        : `Not captured: ${path} is a repository of its own.`,
    ),
  ];
}

export function changeText(change: DeliveryChange): string {
  if ("patch" in change) return change.patch || "This change has no lines to show.";
  switch (change.noPatch) {
    case "not_text":
      return "This file is not text.";
    case "too_long":
      return "This change is too long to show. Open the file on the computer.";
    case "gone":
      return "This change is no longer on the computer.";
  }
}

const FINDINGS: Readonly<Record<ChecklistFinding, string>> = {
  met: "Met",
  not_met: "Not met",
  not_verified: "Not verified",
};

export function findingText({ finding }: ChecklistCheck): string {
  return FINDINGS[finding];
}

/** What shows a finding, as one line. */
export function basisText({ basis }: ChecklistCheck): string | undefined {
  if (!basis) return undefined;
  return basis.kind === "file"
    ? `Changed file: ${basis.path}`
    : `The agent ran: ${basis.command} (${basis.ending})`;
}
