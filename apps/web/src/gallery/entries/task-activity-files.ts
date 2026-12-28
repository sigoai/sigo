import { createStore } from "@sigo/state";

import { joinCommentAttachments } from "../../features/comments/comment-attachments.ts";
import type { CommentFiles } from "../../features/comments/comment-files.ts";
import type { CommentUpload } from "../../features/comments/comment-uploads.ts";
import type {
  TaskCommentDraftStore,
  TaskCommentDrafts,
} from "../../features/tasks/task-comment-drafts.ts";

// The drafts and the files of the TaskActivity board, without a device or a Service.

function noop() {}

/** Drafts that end with the page. */
export function draftsOf(
  initial: TaskCommentDrafts,
  uploading: readonly CommentUpload[],
): TaskCommentDraftStore {
  const uploads = createStore(() => uploading);
  const store = createStore<TaskCommentDrafts>(() => initial);
  return {
    uploads: { ...uploads, start: noop, retry: noop, remove: noop, stop: noop },
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    write(target, taskId, text) {
      const { [target]: _before, ...others } = store.getState();
      store.setState(text ? { ...others, [target]: { id: target, taskId, text } } : others, true);
    },
    discard: noop,
    send: (target, taskId, text) => ({ id: target, target, taskId, text }),
    sent: noop,
    sending: () => [],
    giveBack: () => false,
  };
}

/** A screenshot, drawn with the colors of the theme. */
async function screenshot(): Promise<Blob> {
  const canvas = new OffscreenCanvas(1040, 528);
  const context = canvas.getContext("2d");
  if (context) {
    context.scale(4, 4);
    const colors = getComputedStyle(document.body);
    for (const [x, y, width, height, color] of [
      [14, 14, 107, 6, "--fill-strong"],
      [14, 28, 172, 6, "--fill-regular"],
      [14, 42, 139, 6, "--fill-regular"],
      [14, 100, 102, 18, "--fill-strong"],
    ] as const) {
      context.fillStyle = colors.getPropertyValue(color);
      context.beginPath();
      context.roundRect(x, y, width, height, height / 2);
      context.fill();
    }
  }
  return canvas.convertToBlob({ type: "image/png" });
}
export const FILES: CommentFiles = {
  isOffline: false,
  upload: () => new Promise(() => undefined),
  load: screenshot,
};
const file = (id: string) => `/v1/workspaces/payments/attachments/${id}`;

export const CUSTOMER_SEES = joinCommentAttachments(
  "This is what a customer sees on an iPad. The trace is from the same session.",
  [
    { name: "ipad-safari-17.png", url: file("screenshot-1"), isImage: true, size: undefined },
    { name: "safari-17-trace.zip", url: file("trace-of-17"), isImage: false, size: "2.4 MB" },
  ],
);
