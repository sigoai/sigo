// What a Review card shows (design decision 0208), and the words it has in common on Web and mobile. Presentational:
// the owner of a Local Task maps its state onto these types in one place, and the cards know no other shape.
import type { BotAvatar } from "./presets.ts";

/** The Bot that asks, for a card that is shown away from its chat (rule A1). */
export interface AskingBotView {
  readonly name: string;
  readonly avatar: BotAvatar;
}

/** The computer that keeps the Task. */
export type TaskComputerView =
  | { readonly kind: "cloud" }
  | { readonly kind: "own"; readonly name: string };

export function computerLabel(computer: TaskComputerView): string {
  return computer.kind === "cloud" ? "Cloud computer" : computer.name;
}

/** The computer as the subject of a sentence. */
export function computerSubject(computer: TaskComputerView): string {
  return computer.kind === "cloud" ? "The Cloud computer" : computer.name;
}

/** One item of the checklist. Only `met` and `not_met` rest on a check, so only they must say which one. */
export type ChecklistItemView = { readonly id: string; readonly text: string } & (
  | {
      readonly verdict: "met" | "not_met";
      /** What shows it, such as a command and its result. Untrusted text, shown as it is. */
      readonly basis: string;
      /** Set when `basis` has only the start of a long command. */
      readonly wholeCommand?: string;
    }
  | {
      readonly verdict: "not_verified";
      /** Why nothing shows it, when that is known. */
      readonly reason?: string;
      /** The person can look at it in the preview. */
      readonly inPreview?: boolean;
    }
);

/** What the revision changed. "Nothing", "no repository" and "could not be captured" are three different answers. */
export type ReviewChangesView =
  | {
      readonly kind: "files";
      readonly fileCount: number;
      readonly added: number;
      readonly removed: number;
      /** The first files; there may be fewer than `fileCount`. */
      readonly paths: readonly string[];
      /** What Sigo saw change and did not record, a sentence each. */
      readonly missing?: readonly string[];
      /** Whose changes these may be, when the person could edit there too. */
      readonly note?: string;
    }
  | { readonly kind: "none" }
  | { readonly kind: "no_repository" }
  | {
      readonly kind: "not_captured";
      /** Sentences. */
      readonly why?: string;
    };

/** An answer on its way. Sigo never sends one again by itself (rule A14). */
export type AnswerDelivery<Answer> =
  | { readonly state: "idle" }
  | { readonly state: "sending"; readonly answer: Answer }
  | {
      readonly state: "not_sent";
      /** One sentence, such as `The Cloud computer did not reply.` */
      readonly reason: string;
    };

/** Where and when something was settled. */
export interface SettledView {
  /** How long ago, such as `2m`. */
  readonly when: string;
  /** Another device answered it. Which one is not recorded. */
  readonly elsewhere?: boolean;
}

/** What was read stays; nothing can be answered (rule A23). */
export interface ComputerOfflineView {
  readonly state: "offline";
  readonly computer: TaskComputerView;
  /** How old what is shown is, such as `4 minutes`. */
  readonly readAgo: string;
  /** An answer was on its way when the computer went offline. */
  readonly notSent?: boolean;
}

export type ReviewAnswer =
  | { readonly kind: "accept" }
  | { readonly kind: "request_changes"; readonly feedback: string };

/** Only an open review can be answered, so an offline or a settled one has no way to be. */
export type ReviewStateView =
  | { readonly state: "open"; readonly delivery: AnswerDelivery<ReviewAnswer["kind"]> }
  | ComputerOfflineView
  | ({
      readonly state: "superseded";
      readonly by: number;
      /** It was on the screen when the new one came, so it stays there, gray (rule A21). */
      readonly onScreen: boolean;
    } & SettledView)
  | ({ readonly state: "accepted" | "changes_requested" } & SettledView)
  /** The Task was canceled before anyone answered. */
  | { readonly state: "expired" };

export interface ReviewPictureView {
  readonly id: string;
  readonly kind: "picture" | "recording";
  readonly label: string;
  readonly thumbnailUrl?: string;
}

export interface ReviewView {
  readonly taskTitle: string;
  /** Shown as r1, r2 and so on. */
  readonly revision: number;
  /** How long it has waited, such as `18m`. */
  readonly waiting: string;
  /** What the Bot says about the result. In the conversation it stands above the card already. */
  readonly conclusion?: string;
  /** A claim of the agent. Untrusted text, never Markdown. */
  readonly agentSummary: string;
  /** Empty when the Task has no checklist. */
  readonly checklist: readonly ChecklistItemView[];
  readonly changes: ReviewChangesView;
  /** Empty when the agent left none; the card is complete without them. */
  readonly pictures: readonly ReviewPictureView[];
  readonly review: ReviewStateView;
  /** Where the accepted result is, when only Sigo can tell. */
  readonly resultPlace?: ResultPlace;
}

export interface ResultPlace {
  readonly text: string;
  /** What the owner needs to go there. */
  readonly copy?: { readonly what: "branch" | "path"; readonly value: string };
}

export const VERDICT_LABEL: Readonly<Record<ChecklistItemView["verdict"], string>> = {
  met: "Met",
  not_met: "Not met",
  not_verified: "Not verified",
};

/** What shows the verdict of an item, or that nothing does. */
export function verdictBasis(item: ChecklistItemView): string {
  switch (item.verdict) {
    case "met":
      return item.basis;
    case "not_met":
      return `Does not work yet: ${item.basis}`;
    case "not_verified":
      return item.reason ?? "Nobody checked this. Try it yourself.";
  }
}

export const SHOW_COMMAND = "Show the whole command";
export const HIDE_COMMAND = "Hide the command";

/** A list of up to this many items is shown whole. */
const WHOLE_LIST = 6;

export interface ChecklistView {
  /** What to look at first comes first: not met, not verified, met. */
  readonly shown: readonly ChecklistItemView[];
  /** Only met items ever wait behind a press. */
  readonly folded: readonly ChecklistItemView[];
  readonly notMet: number;
  readonly notVerified: number;
}

export function checklistView(items: readonly ChecklistItemView[]): ChecklistView {
  const having = (verdict: ChecklistItemView["verdict"]) =>
    items.filter((item) => item.verdict === verdict);
  const notMet = having("not_met");
  const notVerified = having("not_verified");
  const met = having("met");
  const unproven = [...notMet, ...notVerified];
  // Next to something that is not proven, a long list of what is only hides it.
  const metShown = items.length <= WHOLE_LIST ? met.length : unproven.length > 0 ? 0 : WHOLE_LIST;
  return {
    shown: [...unproven, ...met.slice(0, metShown)],
    folded: met.slice(metShown),
    notMet: notMet.length,
    notVerified: notVerified.length,
  };
}

/** At the right of the title: how much of what was asked for is proven, counted once. */
export function checkedCount(items: readonly ChecklistItemView[]): string | undefined {
  if (items.length === 0) return undefined;
  const met = items.filter(({ verdict }) => verdict === "met").length;
  return met === items.length ? "All checked" : `${met} of ${items.length} checked`;
}

export const NO_CHECKLIST = "This Task has no checklist, so nothing was checked against one.";

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The folder of a path, empty for a file at the top. */
export function folderName(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function fileCountLabel(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

const NO_DIFF: Readonly<Record<Exclude<ReviewChangesView["kind"], "files">, string>> = {
  none: "No files were changed",
  no_repository: "No repository: changes not captured",
  not_captured:
    "The changes could not be captured. Look at them in the terminal before you accept.",
};

/** What stands in the place of the changes when there is no diff to open. */
export function noDiffText(changes: Exclude<ReviewChangesView, { kind: "files" }>): string {
  return changes.kind === "not_captured" && changes.why
    ? `${changes.why} ${NO_DIFF.not_captured}`
    : NO_DIFF[changes.kind];
}

export const COPY_RESULT_PLACE = { branch: "Copy name", path: "Copy path" } as const;

/** The block of a card whose computer cannot be reached. `answer` is what waits, such as `accept it`. */
export function offlineNotice(
  { computer, notSent, readAgo }: ComputerOfflineView,
  answer: string,
): { readonly title: string; readonly text: string } {
  return {
    title: "Computer offline",
    text: `${notSent ? "Your answer was not sent. " : ""}${computerSubject(computer)} keeps this Task. You can ${answer} when the computer is back. What you see is from ${readAgo} ago.`,
  };
}

/** The one line of something that is settled: what happened, and when or where (rule A13). */
export interface SettledLine {
  readonly result: string;
  /** Unset where nothing more helps: a result says no time and no revision in the conversation (decision 0225). */
  readonly note?: string;
  /** The owner took it, so it has a tick. */
  readonly done?: boolean;
}

/** A settled line where it stands alone, as text. */
export function settledText({ result, note }: SettledLine): string {
  return note === undefined ? result : `${result} \u00b7 ${note}`;
}

export function settledNote({ when, elsewhere }: SettledView): string {
  return elsewhere ? `Answered elsewhere \u00b7 ${when}` : when;
}

/** Undefined while the card itself is shown. */
export function reviewLine({ review }: ReviewView): SettledLine | undefined {
  switch (review.state) {
    case "open":
    case "offline":
      return undefined;
    case "superseded":
      return review.onScreen ? undefined : { result: "Replaced by a newer one" };
    case "accepted":
      return {
        result: review.elsewhere ? "Accepted on another device" : "Accepted",
        done: true,
      };
    case "changes_requested":
      return { result: "You asked for changes" };
    case "expired":
      return { result: "You canceled the Task" };
  }
}

/** One line of a diff, with its numbers before and after. */
export interface ReviewDiffLine {
  readonly kind: "context" | "add" | "remove";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface ReviewDiffHunk {
  readonly header: string;
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly ReviewDiffLine[];
}

/** One file of the revision. What cannot be shown says so in its place. */
export type ReviewFileView = {
  readonly path: string;
  /** What happened to it besides its lines, such as `Renamed from old.ts`. */
  readonly fact?: string;
} & (
  | {
      readonly kind: "lines";
      readonly added: number;
      readonly removed: number;
      readonly hunks: readonly ReviewDiffHunk[];
      /** Lines left out at the end until the person asks for them; 0 when all are here. */
      readonly cutLines: number;
    }
  /**
   * Its lines are read when the person asks for them: it is long, or many files come before it, or the
   * last read failed.
   */
  | {
      readonly kind: "long" | "later" | "failed";
      readonly added: number;
      readonly removed: number;
      readonly reading: boolean;
    }
  | { readonly kind: "picture" }
  | { readonly kind: "binary" }
  /** The computer gives no lines, for a reason in one sentence. */
  | { readonly kind: "unread"; readonly reason: string }
);

const NO_LINES: Readonly<Record<Exclude<ReviewFileView["kind"], "lines" | "unread">, string>> = {
  long: "This file is long.",
  later: "This file is not shown yet.",
  failed: "This file could not be read.",
  picture: "A picture. Its lines cannot be shown.",
  binary: "Not a text file. Its lines cannot be shown.",
};

/** What stands in the place of the lines of a file. */
export function noLinesText(file: Exclude<ReviewFileView, { kind: "lines" }>): string {
  return file.kind === "unread" ? file.reason : NO_LINES[file.kind];
}

/** What stands after the lines of a file that is not shown to its end. */
export const cutLinesText = (count: number): string =>
  `${count} more ${count === 1 ? "line" : "lines"}`;

export type ReviewDiffView =
  | { readonly state: "loading" }
  /** The read failed, for a reason in one sentence. */
  | { readonly state: "failed"; readonly reason: string }
  | {
      readonly state: "ready";
      readonly added: number;
      readonly removed: number;
      /** How many files changed; there may be fewer in `files`. */
      readonly fileCount: number;
      readonly files: readonly [ReviewFileView, ...ReviewFileView[]];
      /** What the list leaves out, a sentence each. */
      readonly missing?: readonly string[];
    };

export const DIFF_ABOUT =
  "Everything that changed since the work started: committed, not committed, and new files.";

/**
 * What a Worktree that Sigo made holds beyond the accepted revision. A Lent terminal and a named directory
 * have no such view: Sigo never discards files there.
 */
export interface LeftoverChangesView {
  readonly revision: number;
  readonly directory: string;
  /** Empty when Sigo cannot tell what differs. */
  readonly files: readonly LeftoverFileView[];
  /** There may be more than `files` lists. */
  readonly fileCount: number;
  /** What `files` leaves out, or why it is empty, a sentence each. */
  readonly missing: readonly string[];
  /** False when Sigo cannot see everything in the Worktree: then only the person can remove it. */
  readonly canDiscard: boolean;
  readonly state:
    | {
        readonly state: "open";
        readonly delivery: AnswerDelivery<LeftoverAnswer["kind"]>;
      }
    | ComputerOfflineView;
}

export interface LeftoverFileView {
  readonly path: string;
  /** Unset for a file that is not text. */
  readonly lines?: { readonly added: number; readonly removed: number };
}

export type LeftoverAnswer = { readonly kind: "follow_up" } | { readonly kind: "discard" };

export function leftoverWords({ fileCount }: LeftoverChangesView): {
  readonly title: string;
  readonly text: string;
  readonly discardTitle: string;
  readonly discardText: string;
} {
  const label = fileCountLabel(fileCount);
  const known = fileCount > 0;
  return {
    title: known ? `${label} changed after you accepted` : "The Worktree was kept",
    text: !known
      ? "What you accepted is safe. The Worktree stays until you decide."
      : fileCount !== 1
        ? "They are not in what you accepted. They stay until you decide."
        : "It is not in what you accepted. It stays until you decide.",
    discardTitle: known ? `Discard the changes in ${label}?` : "Discard this Worktree?",
    discardText: known
      ? "They cannot be brought back. What you accepted stays."
      : "It cannot be brought back. What you accepted stays.",
  };
}
