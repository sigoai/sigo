// Task identifier formatting, parsing, and branch-name slug generation (ADR-0045, Decision 0072).

export const TASKS_COLLECTION = "tasks";

const TASK_IDENTIFIER_PATTERN = /^([A-Za-z]{2,5})-([1-9]\d*)$/;
const MAX_BRANCH_SLUG_LENGTH = 48;

export interface ParsedTaskIdentifier {
  readonly key: string;
  readonly number: number;
}

/** Formats a confirmed Task's canonical identifier (`<KEY>-<number>`). */
export function formatTaskIdentifier(workspaceKey: string, number: number): string {
  return `${workspaceKey}-${String(number)}`;
}

/**
 * Parses a Task identifier (`PAY-41` or `old-7`, case-insensitive on the Workspace key)
 * into `{ key, number }`, returning `null` if malformed.
 */
export function parseTaskIdentifier(raw: string): ParsedTaskIdentifier | null {
  const trimmed = raw.trim();
  const match = TASK_IDENTIFIER_PATTERN.exec(trimmed);
  if (!match) return null;
  const rawKey = match[1];
  const rawNumber = match[2];
  if (!rawKey || !rawNumber) return null;
  const number = Number.parseInt(rawNumber, 10);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return {
    key: rawKey.toUpperCase(),
    number,
  };
}

/**
 * Generates the canonical git branch name for a Task (`<key>-<number>-<slug>`, Decision 0072).
 * Falls back cleanly to `<key>-<number>` when the title contains no ASCII alphanumeric slug characters.
 */
export function formatTaskBranchName(workspaceKey: string, number: number, title: string): string {
  const prefix = `${workspaceKey.toLowerCase()}-${String(number)}`;
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_BRANCH_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return slug.length > 0 ? `${prefix}-${slug}` : prefix;
}
