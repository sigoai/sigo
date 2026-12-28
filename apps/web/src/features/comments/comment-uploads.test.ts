import { expect, it, vi } from "vitest";

import type { CommentAttachment } from "./comment-attachments.ts";
import { createCommentUploads, type UploadCommentFile } from "./comment-uploads.ts";

const file = (name: string) => new File(["x"], name);
const done: CommentAttachment = {
  name: "a.zip",
  url: "/v1/workspaces/ws/attachments/12345678",
  isImage: false,
  size: "1 B",
};

/** An upload that ends when the test says so. */
function controlled() {
  const calls: {
    readonly signal: AbortSignal;
    readonly onProgress: (percent: number) => void;
    readonly resolve: (attachment: CommentAttachment) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  const upload: UploadCommentFile = (_file, options) =>
    new Promise((resolve, reject) => calls.push({ ...options, resolve, reject }));
  return { calls, upload };
}

it("says how far a file is, and hands it over once", async () => {
  const uploads = createCommentUploads();
  const { calls, upload } = controlled();
  const onDone = vi.fn();
  uploads.start("task:1", file("a.zip"), upload, onDone);
  calls[0]?.onProgress(64);
  expect(uploads.getState()).toMatchObject([
    { target: "task:1", name: "a.zip", percent: 64, failed: false },
  ]);
  calls[0]?.resolve(done);
  await vi.waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(done));
  expect(uploads.getState()).toEqual([]);
});

it("keeps a file that failed until it is tried again or removed", async () => {
  const uploads = createCommentUploads();
  const { calls, upload } = controlled();
  const onDone = vi.fn();
  uploads.start("task:1", file("a.zip"), upload, onDone);
  calls[0]?.reject(new Error("offline"));
  await vi.waitFor(() => expect(uploads.getState()[0]?.failed).toBe(true));
  const id = uploads.getState()[0]?.id ?? 0;
  uploads.retry(id);
  expect(uploads.getState()).toMatchObject([{ failed: false, percent: 0 }]);
  calls[1]?.resolve(done);
  await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
});

it("stops what is removed, and what a field gives up", async () => {
  const uploads = createCommentUploads();
  const { calls, upload } = controlled();
  const onDone = vi.fn();
  for (const target of ["task:1", "comment:2", "comment:2"])
    uploads.start(target, file("a.zip"), upload, onDone);
  uploads.remove(uploads.getState()[0]?.id ?? 0);
  expect(calls.map(({ signal }) => signal.aborted)).toEqual([true, false, false]);
  uploads.stop("comment:2");
  expect(calls.every(({ signal }) => signal.aborted)).toBe(true);
  for (const call of calls) call.resolve(done);
  await Promise.resolve();
  expect(uploads.getState()).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
});
