import { officialWebOriginForService } from "@sigo/accounts/contract";
import { buildPageAddress, type Page } from "@sigo/commands";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import { assigneeAccountId, type TaskAssignee } from "@sigo/tasks/contract";
import { formatTaskIdentifier } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";

import { officialApiOrigin } from "../account/official-site.ts";

export {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  type InlineMarkdownToken,
  type MarkdownBlock,
} from "./task-markdown.ts";

// Pure helpers for Task detail links, pending-number confirmation waits, clipboard copy,
// and DeskTaskDetail date/time formatting (Decision 0124, SIGO-654).

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface ConfirmedTaskNumber {
  readonly number: number;
  readonly identifier: string;
  readonly workspaceKey: string;
}

/**
 * Waits until a newly created Task's pending number (`PAY-...`) has been assigned by `WorkspaceStore`
 * before `Copy link` / `Copy ID` writes to the clipboard (Decision 0124).
 */
export function waitForConfirmedTaskNumber(
  session: WorkspaceSyncSession,
  taskId: string,
  signal?: AbortSignal,
): Promise<ConfirmedTaskNumber> {
  const collection = session.getCollection(tasksCollectionDescriptor);

  const readConfirmed = (): ConfirmedTaskNumber | null => {
    const task = collection.get(taskId);
    if (!task || task.deletedAt !== null) return null;
    if (task.number === null) return null;
    const workspaceKey = session.getWorkspaceKey() || task.identifier?.split("-")[0] || "";
    const identifier = task.identifier ?? formatTaskIdentifier(workspaceKey, task.number);
    return { number: task.number, identifier, workspaceKey };
  };

  const immediate = readConfirmed();
  if (immediate) return Promise.resolve(immediate);

  if (signal?.aborted) {
    return Promise.reject(new Error("Aborted waiting for confirmed Task number."));
  }

  return new Promise<ConfirmedTaskNumber>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      unsubCollection();
      unsubSession();
      signal?.removeEventListener("abort", onAbort);
    };

    const check = () => {
      if (settled) return;
      const confirmed = readConfirmed();
      if (confirmed) {
        settled = true;
        cleanup();
        resolve(confirmed);
        return;
      }
      const current = collection.get(taskId);
      if (!current || current.deletedAt !== null) {
        settled = true;
        cleanup();
        reject(new Error("Task was deleted before its number was confirmed."));
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Aborted waiting for confirmed Task number."));
    };

    const unsubCollection = collection.subscribe(check);
    const unsubSession = session.subscribe(check);
    signal?.addEventListener("abort", onAbort, { once: true });
    check();
  });
}

function shareableWebOriginForService(serviceOrigin: string | undefined): string {
  if (!serviceOrigin) return "https://sigo.sh";
  try {
    const parsed = new URL(serviceOrigin);
    const official = officialWebOriginForService(parsed.origin);
    if (official) return official;
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
  } catch {
    // Malformed serviceOrigin falls back to the official Sigo Web origin.
  }
  return "https://sigo.sh";
}

type ShareOrigin = {
  readonly serviceOrigin?: string | undefined;
  readonly webOrigin?: string | undefined;
};

export function buildTaskShareUrl(
  currentHref: string,
  address: string,
  taskId: string,
  options?: ShareOrigin & { readonly commentId?: string | undefined },
): string {
  return workspaceShareUrl(
    currentHref,
    { kind: "task", address, taskId, comment: options?.commentId },
    options,
  );
}

export function buildTaskViewShareUrl(
  currentHref: string,
  address: string,
  view: string,
  options?: ShareOrigin,
): string {
  return workspaceShareUrl(currentHref, { kind: "tasks", address, view }, options);
}

export function buildWorkspaceResourceShareUrl(
  currentHref: string,
  address: string,
  resource: { readonly kind: "project" | "document"; readonly id: string },
  options?: ShareOrigin & { readonly documentComment?: string },
): string {
  return workspaceShareUrl(
    currentHref,
    resource.kind === "document"
      ? { kind: "document", address, document: resource.id, comment: options?.documentComment }
      : { kind: "project", address, project: resource.id },
    options,
  );
}

/** Desktop copies a browser URL for the active Service. Browser links stay on the current site. */
export function workspaceShareUrl(currentHref: string, page: Page, options?: ShareOrigin): string {
  const current = new URL(currentHref);
  const browser = current.protocol === "http:" || current.protocol === "https:";
  const service = options?.serviceOrigin ?? current.searchParams.get("service") ?? undefined;
  const origin = browser
    ? current.origin
    : new URL(options?.webOrigin || shareableWebOriginForService(service)).origin;
  const defaultService = officialApiOrigin(origin) ?? (origin === service ? origin : undefined);
  return new URL(buildPageAddress({ ...page, service }, defaultService), origin).href;
}

/** Writes text to the clipboard if available. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  await navigator.clipboard.writeText(text);
  return true;
}

/** Formats an epoch timestamp as a short month + day string (`Dec 4`, `Jan 9`). */
export function formatTaskDetailDate(timestampMs: number): string {
  const date = new Date(timestampMs);
  const monthName = SHORT_MONTHS[date.getUTCMonth()] ?? "";
  return `${monthName} ${String(date.getUTCDate())}`;
}

/** Formats an elapsed timestamp for the Task detail `Updated` property (`Just now`, `9m ago`, `1d ago`). */
export function formatTaskDetailRelativeTime(
  timestampMs: number,
  now: number = Date.now(),
): string {
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${String(diffMin)}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${String(diffHr)}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${String(diffDays)}d ago`;
  return formatTaskDetailDate(timestampMs);
}

export function assigneeName(assignee: TaskAssignee, members: ReadonlyMap<string, string>) {
  const id = assigneeAccountId(assignee);
  return id === null ? null : (members.get(id) ?? "Former member");
}
