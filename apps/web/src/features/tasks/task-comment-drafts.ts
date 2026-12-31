import { documentCommentAnchorSchema, type DocumentCommentAnchor } from "@sigo/comments/contract";
import { createPersistedStore, type PersistedStore, type SyncKeyValueStorage } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { uuidv7 } from "@sigo/workspaces/contract";
import { z } from "zod";

import {
  joinCommentAttachments,
  splitCommentAttachments,
} from "../comments/comment-attachments.ts";
import { createCommentUploads, type CommentUploads } from "../comments/comment-uploads.ts";
import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// Comments that are being written on this device (decision 0215, ADR-0112). One value holds all drafts of one person in
// one Workspace, so a new comment, every reply and every edit keep their own text, a deleted Task finds what belonged to
// it, and leaving the Workspace removes one key. Other tabs and windows follow. A text that was just sent is in the same
// value until the outbox has it, so there is no moment in which the device has neither.

const TASK_COMMENT_DRAFTS_PREFIX = "sigo:task-comment-drafts:v1:";

type DraftKind = "document" | "task" | "thread" | "comment" | "review";

/**
 * The field a draft belongs to: a new comment on a Task, a reply to a thread, the edit of a comment, or what
 * should change in the result of a Task.
 */
export type TaskCommentDraftTarget = `${DraftKind}:${string}`;
/** Those that become a comment. */
export type CommentTarget = Exclude<TaskCommentDraftTarget, `review:${string}`>;

/** What a field is about. Its target is the name of its draft. */
export function readDraftTarget(target: string): {
  readonly kind: DraftKind;
  readonly id: string;
} {
  const separator = target.indexOf(":");
  const kind = target.slice(0, separator);
  return {
    kind:
      kind === "document" || kind === "task" || kind === "thread" || kind === "review"
        ? kind
        : "comment",
    id: target.slice(separator + 1),
  };
}

const draftSchema = z.object({
  /** Names the change that the text becomes, and the comment when it is a new one. */
  id: z.string().min(1),
  taskId: z.string().min(1),
  text: z.string(),
  anchor: documentCommentAnchorSchema.optional(),
  /** Text that came back because it was not posted. It stands before what was typed since. */
  returned: z
    .object({
      /** The changes it came back from, so that two tabs, or a restart, give each back once. */
      mutationIds: z.array(z.string()),
      /** How much of the start of `text` it is, or 0 once it was edited. */
      length: z.number().int().nonnegative(),
      /** Why, for the person who wrote it. */
      problem: z.string(),
    })
    .optional(),
});
export type TaskCommentDraft = z.infer<typeof draftSchema>;

const sendingSchema = z.object({
  id: z.string().min(1),
  target: z.templateLiteral([z.enum(["document", "task", "thread", "comment"]), ":", z.string()]),
  taskId: z.string().min(1),
  text: z.string().min(1),
  anchor: documentCommentAnchorSchema.optional(),
  document: z.literal(true).optional(),
});
/** A text that has left its field and is not known to be in the outbox yet. */
export type SendingTaskComment = Readonly<z.infer<typeof sendingSchema>>;

const documentDraftSchema = z.object({
  id: z.string().min(1),
  anchor: documentCommentAnchorSchema,
  text: z.string(),
  threadId: z.string().optional(),
  problem: z.string().optional(),
});

const documentCommentsSchema = z.object({
  open: z.boolean().optional(),
  drafts: z.array(documentDraftSchema).optional(),
});
export type LocalDocumentComments = z.infer<typeof documentCommentsSchema>;
const storedSchema = z
  .object({
    documents: z.record(z.string(), documentCommentsSchema).optional(),
    drafts: z.record(z.string(), draftSchema),
    sending: z.array(sendingSchema),
  })
  .transform((value) => {
    // Move earlier Document drafts to the same fields as Task replies and edits.
    for (const [taskId, local] of Object.entries(value.documents ?? {})) {
      for (const { id, anchor, text, threadId, problem } of local.drafts ?? []) {
        value.drafts[threadId ? `thread:${threadId}` : `document:${id}`] = {
          id,
          taskId,
          text,
          ...(!threadId && { anchor }),
          ...(problem && { returned: { problem, mutationIds: [], length: text.length } }),
        };
      }
      delete local.drafts;
    }
    return value;
  });
type StoredTaskComments = z.infer<typeof storedSchema>;
export type TaskCommentDrafts = Readonly<Record<string, TaskCommentDraft>>;

const NOTHING: StoredTaskComments = { drafts: {}, sending: [] };

export interface ReturnedTaskComment {
  readonly anchor?: DocumentCommentAnchor | undefined;
  readonly mutationId: string;
  readonly target: TaskCommentDraftTarget;
  readonly taskId: string;
  readonly text: string;
  readonly problem: string;
}

export interface TaskCommentDraftScope {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly accountId: string;
}

export interface TaskCommentDraftStore extends Pick<
  PersistedStore<TaskCommentDrafts>,
  "getState" | "getInitialState" | "subscribe"
> {
  /** The files on their way to a field. A draft has them once they are at the Service. */
  readonly uploads: CommentUploads;
  /** Keeps what a field holds. Empty text removes the draft. */
  write(
    target: TaskCommentDraftTarget,
    taskId: string,
    text: string,
    anchor?: DocumentCommentAnchor,
  ): void;
  /** Lets go of a draft, whatever field it had. */
  discard(target: string): void;
  /** Empties a field in the same write that keeps its text until `sent`. */
  send(target: CommentTarget, taskId: string, text: string, document?: true): SendingTaskComment;
  /** The outbox has the text now. */
  sent(id: string): void;
  /** What an earlier start of Sigo did not see reach the outbox, in the order it was written. */
  sending(): readonly SendingTaskComment[];
  /**
   * Puts a text that was not posted back in its field, before what was typed since and after what came
   * back earlier. True once this device keeps it, so the caller may let go of its own copy.
   */
  giveBack(comment: ReturnedTaskComment): boolean;
}

/** A full or blocked storage must not take the text out of the field: the draft then lives as long as the page. */
const draftStorage: SyncKeyValueStorage = {
  ...localPreferenceStorage,
  setItem(key, value) {
    try {
      localPreferenceStorage.setItem(key, value);
    } catch {
      // The store publishes the text all the same.
    }
  },
};

const stores = new Map<string, PersistedStore<StoredTaskComments>>();
const uploadsOf = new Map<string, CommentUploads>();

function persistedDrafts(scope: TaskCommentDraftScope): {
  readonly name: string;
  readonly store: PersistedStore<StoredTaskComments>;
} {
  // Inline template so the storage inventory can read the documented `sigo:task-comment-drafts:v1:*` prefix.
  const name = `sigo:task-comment-drafts:v1:${encodeURIComponent(scope.serviceOrigin)}:${encodeURIComponent(scope.workspaceId)}:${encodeURIComponent(scope.accountId)}`;
  const existing = stores.get(name);
  if (existing) return { name, store: existing };
  const store = createPersistedStore<StoredTaskComments>({
    key: { name, medium: "localStorage", retention: "service" },
    schema: storedSchema,
    storage: draftStorage,
    defaultValue: NOTHING,
  });
  stores.set(name, store);
  return { name, store };
}

/** Starts remain local until the first comment has been queued. */
export function documentCommentDrafts(scope: TaskCommentDraftScope, documentId: string) {
  const { store } = persistedDrafts(scope);
  const empty: LocalDocumentComments = {};
  return {
    getState: () => store.getState().documents?.[documentId] ?? empty,
    getInitialState: () => store.getInitialState().documents?.[documentId] ?? empty,
    subscribe: (listener: () => void) => store.subscribe(listener),
    update(change: (current: LocalDocumentComments) => LocalDocumentComments) {
      store.update((before) => ({
        ...before,
        documents: {
          ...before.documents,
          [documentId]: change(before.documents?.[documentId] ?? empty),
        },
      }));
    },
  };
}

/** Whether the device itself has the text, and not only this page. */
function isStored(name: string, target: TaskCommentDraftTarget, mutationId: string): boolean {
  try {
    const raw = localStorage.getItem(name);
    const stored = raw ? storedSchema.safeParse(JSON.parse(raw)) : undefined;
    return stored?.data?.drafts[target]?.returned?.mutationIds.includes(mutationId) ?? false;
  } catch {
    // Storage is blocked.
    return false;
  }
}

function withReturned(
  before: TaskCommentDraft | undefined,
  { mutationId, taskId, text, problem, anchor }: ReturnedTaskComment,
): TaskCommentDraft {
  // The files of both stay the last lines of the draft.
  const back = splitCommentAttachments(text);
  const held = splitCommentAttachments(before?.text ?? "");
  const earlier = held.text.slice(0, before?.returned?.length ?? 0);
  const typed = held.text.slice(earlier.length).replace(/^\n+/, "");
  const returned = [earlier, back.text].filter(Boolean).join("\n\n");
  return {
    ...(anchor && { anchor }),
    id: before?.id ?? uuidv7(),
    taskId,
    text: joinCommentAttachments([returned, typed].filter(Boolean).join("\n\n"), [
      ...held.attachments,
      ...back.attachments,
    ]),
    returned: {
      mutationIds: [...(before?.returned?.mutationIds ?? []), mutationId],
      length: returned.length,
      problem,
    },
  };
}

function withTyped(
  before: TaskCommentDraft | undefined,
  taskId: string,
  text: string,
): TaskCommentDraft {
  const id = before?.id ?? uuidv7();
  if (!before?.returned) return { id, taskId, text };
  const { returned } = before;
  const intact = text.startsWith(before.text.slice(0, returned.length));
  return { id, taskId, text, returned: { ...returned, length: intact ? returned.length : 0 } };
}

function without(sending: readonly SendingTaskComment[], id: string): SendingTaskComment[] {
  return sending.filter((comment) => comment.id !== id);
}

/** The drafts of one person in one Workspace. The same scope always gives the same drafts. */
export function taskCommentDrafts(scope: TaskCommentDraftScope): TaskCommentDraftStore {
  const { name, store } = persistedDrafts(scope);
  const uploads = uploadsOf.get(name) ?? createCommentUploads();
  uploadsOf.set(name, uploads);
  function keep(next: StoredTaskComments): void {
    const documents = store.getState().documents;
    if (documents || Object.keys(next.drafts).length > 0 || next.sending.length > 0)
      store.setState({ ...next, ...(documents && { documents }) });
    else store.clear();
  }
  function discard(target: string): void {
    const { drafts, sending } = store.getState();
    const { [target]: before, ...others } = drafts;
    if (before) keep({ drafts: others, sending });
  }
  return {
    uploads,
    getState: () => store.getState().drafts,
    getInitialState: () => store.getInitialState().drafts,
    subscribe: (listener) =>
      store.subscribe((state, before) => listener(state.drafts, before.drafts)),
    write(target, taskId, text, start) {
      const { drafts, sending } = store.getState();
      const { [target]: before, ...others } = drafts;
      if (!start && (before?.text ?? "") === text) return;
      const anchor = start ?? before?.anchor;
      if (text || anchor)
        keep({
          drafts: {
            ...others,
            [target]: {
              ...withTyped(before, taskId, text),
              ...(anchor && { anchor }),
              ...(start && { id: readDraftTarget(target).id }),
            },
          },
          sending,
        });
      else discard(target);
    },
    discard,
    send(target, taskId, text, document) {
      const { drafts, sending } = store.getState();
      const { [target]: before, ...others } = drafts;
      const comment = {
        id: before?.id ?? uuidv7(),
        target,
        taskId,
        text,
        ...(document && { document }),
        ...(before?.anchor && { anchor: before.anchor }),
      };
      keep({ drafts: others, sending: [...sending, comment] });
      return comment;
    },
    sent(id) {
      const { drafts, sending } = store.getState();
      const waiting = without(sending, id);
      if (waiting.length < sending.length) keep({ drafts, sending: waiting });
    },
    sending: () => store.getState().sending,
    giveBack(comment) {
      const { target, mutationId } = comment;
      const { drafts, sending } = store.getState();
      const before = drafts[target];
      const isBack = before?.returned?.mutationIds.includes(mutationId);
      keep({
        drafts: isBack ? drafts : { ...drafts, [target]: withReturned(before, comment) },
        sending: without(sending, mutationId),
      });
      return isStored(name, target, mutationId);
    },
  };
}

/** What one field holds, and nothing when it is empty. */
export function useTaskCommentDraft(
  drafts: TaskCommentDraftStore,
  target: TaskCommentDraftTarget,
): TaskCommentDraft | undefined {
  return useStore(drafts, (all) => all[target]);
}

function clearDrafts(prefix: string): void {
  // What is still on its way must not become a draft again.
  for (const [name, uploads] of uploadsOf) if (name.startsWith(prefix)) uploads.stop();
  // Text that storage refused is only in its store.
  const names = new Set(stores.keys());
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key) names.add(key);
    }
  } catch {
    // Storage that cannot be listed has nothing to clean up.
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    try {
      const store = stores.get(name);
      if (store) store.clear({ failClosed: true });
      else localStorage.removeItem(name);
    } catch {
      // Storage unavailable: nothing persisted to erase.
    }
  }
}

/** Removes every comment draft of a Workspace that this person left or lost. */
export function clearWorkspaceTaskCommentDrafts(serviceOrigin: string, workspaceId: string): void {
  clearDrafts(
    `${TASK_COMMENT_DRAFTS_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}:`,
  );
}

/** Removes every comment draft under `serviceOrigin` on sign-out or account switch. */
export function clearAllTaskCommentDrafts(serviceOrigin: string): void {
  clearDrafts(`${TASK_COMMENT_DRAFTS_PREFIX}${encodeURIComponent(serviceOrigin)}:`);
}
