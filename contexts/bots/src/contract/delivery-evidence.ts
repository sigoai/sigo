/** What Sigo itself saw of a result and what the Bot found in it. Paths, commands and outputs were
 * written by an agent or a tool: show them as plain text. */
export interface DeliveryEvidence {
  readonly changes: DeliveryChanges;
  /** In the order of the checklist. Empty until the Bot checked the result. */
  readonly checks: readonly ChecklistCheck[];
  /** Set when the changed app can be opened. */
  readonly preview?: DeliveryPreview;
}

/** Only results from before Local Tasks have one (ADR-0104). */
export interface DeliveryPreview {
  readonly title: string;
  /** Opening it wakes its computer. */
  readonly asleep: boolean;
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

/** What the lists of a result leave out, one line each. */
export function missingChanges(changes: CapturedChanges): readonly string[] {
  const unlisted = changes.totalFiles - changes.files.length;
  return [
    ...(unlisted > 0
      ? [
          unlisted === 1
            ? "1 more changed file is not listed."
            : `${unlisted} more changed files are not listed.`,
        ]
      : []),
    ...changes.leftOut.map(({ path, reason }) =>
      reason === "too_large"
        ? `Not captured: ${path} is too large.`
        : `Not captured: ${path} is a repository of its own.`,
    ),
  ];
}
