import { officialWebOriginForService } from "@sigo/accounts/contract";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import { assigneeAccountId, type TaskAssignee } from "@sigo/tasks/contract";
import { formatTaskIdentifier } from "@sigo/tasks/contract";
import { workspaceBrowserSearch, type WorkspaceBrowserResource } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";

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

/**
 * Builds a canonical `?workspaces=<id>&task=<KEY-N>` share URL while preserving `?service=...`.
 * On Desktop (`sigo-app://web/...`), rewrites the base to the shareable Web origin so copied
 * links open cleanly in browsers and on teammates' machines instead of leaking `sigo-app://`.
 */
export function buildTaskShareUrl(
  currentHref: string,
  workspaceId: string,
  identifier: string,
  options?: {
    /** Leads to this comment of the Task. */
    readonly commentId?: string | undefined;
    readonly serviceOrigin?: string | undefined;
    readonly webOrigin?: string | undefined;
  },
): string {
  const commentId = options?.commentId;
  return workspaceShareUrl(
    currentHref,
    {
      ...workspaceBrowserSearch(workspaceId, { kind: "task", id: identifier }),
      ...(commentId && { taskComment: commentId }),
    },
    options,
  );
}

/** A link that opens one View of the Workspace's Task list. */
export function buildTaskViewShareUrl(
  currentHref: string,
  workspaceId: string,
  viewId: string,
  options?: { readonly serviceOrigin?: string | undefined },
): string {
  return workspaceShareUrl(
    currentHref,
    { ...workspaceBrowserSearch(workspaceId), taskView: viewId },
    options,
  );
}

export function buildWorkspaceResourceShareUrl(
  currentHref: string,
  workspaceId: string,
  resource: WorkspaceBrowserResource,
  options?: {
    readonly documentComment?: string;
    readonly serviceOrigin?: string | undefined;
    readonly webOrigin?: string | undefined;
  },
): string {
  const search = workspaceBrowserSearch(workspaceId, resource);
  if (resource.kind === "document" && options?.documentComment)
    search.documentComment = options.documentComment;
  return workspaceShareUrl(currentHref, search, options);
}

function workspaceShareUrl(
  currentHref: string,
  search: Record<string, string>,
  options?: {
    readonly serviceOrigin?: string | undefined;
    readonly webOrigin?: string | undefined;
  },
): string {
  const current = new URL(currentHref);
  const isHttpWeb = current.protocol === "http:" || current.protocol === "https:";
  const url = isHttpWeb
    ? current
    : new URL("/", options?.webOrigin || shareableWebOriginForService(options?.serviceOrigin));

  if (!isHttpWeb && options?.serviceOrigin) {
    const isDefaultServiceForOrigin =
      (url.origin === "https://sigo.sh" && options.serviceOrigin === "https://api.sigo.sh") ||
      (url.origin === "https://staging.sigo.sh" &&
        options.serviceOrigin === "https://api.staging.sigo.sh") ||
      url.origin === options.serviceOrigin;
    if (!isDefaultServiceForOrigin) {
      url.searchParams.set("service", options.serviceOrigin);
    }
  }

  for (const key of [
    "workspaceSettings",
    "tab",
    "task",
    "taskComment",
    "taskView",
    "taskLabel",
    "taskStatus",
    "document",
    "documentComment",
    "project",
    "design",
  ]) {
    url.searchParams.delete(key);
  }
  for (const [key, value] of Object.entries(search)) {
    url.searchParams.set(key, value);
  }
  return url.href;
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
