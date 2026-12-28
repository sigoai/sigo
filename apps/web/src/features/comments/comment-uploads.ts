import { createStore, type StoreApi } from "@sigo/state";

import type { CommentAttachment } from "./comment-attachments.ts";

// Files on their way to the Service. They belong to the field they were put in, not to the component that draws it, so
// an upload goes on while its field is not on the screen, and its file waits in the draft.

export interface CommentUpload {
  readonly id: number;
  /** The field it was put in. */
  readonly target: string;
  readonly name: string;
  readonly percent: number;
  readonly failed: boolean;
}

export type UploadCommentFile = (
  file: File,
  options: { readonly signal: AbortSignal; readonly onProgress: (percent: number) => void },
) => Promise<CommentAttachment>;

export interface CommentUploads extends Pick<
  StoreApi<readonly CommentUpload[]>,
  "getState" | "getInitialState" | "subscribe"
> {
  /** `onDone` keeps the file in the draft, whether its field is on the screen or not. */
  start(
    target: string,
    file: File,
    upload: UploadCommentFile,
    onDone: (attachment: CommentAttachment) => void,
  ): void;
  readonly retry: (id: number) => void;
  readonly remove: (id: number) => void;
  /** Gives up what was put in one field, or in all of them. */
  stop(target?: string): void;
}

let lastId = 0;

export function createCommentUploads(): CommentUploads {
  const store = createStore((): readonly CommentUpload[] => []);
  const running = new Map<number, { readonly send: () => void; controller: AbortController }>();

  const set = (uploads: readonly CommentUpload[]) => store.setState(uploads, true);
  function change(id: number, values: Partial<CommentUpload>) {
    set(store.getState().map((each) => (each.id === id ? Object.assign({}, each, values) : each)));
  }
  function remove(id: number) {
    running.get(id)?.controller.abort();
    running.delete(id);
    set(store.getState().filter((each) => each.id !== id));
  }

  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    start(target, file, upload, onDone) {
      const id = ++lastId;
      const send = () => {
        const controller = new AbortController();
        running.set(id, { send, controller });
        const { signal } = controller;
        upload(file, {
          signal,
          onProgress: (percent) => {
            if (!signal.aborted) change(id, { percent });
          },
        }).then(
          (attachment) => {
            if (signal.aborted) return;
            remove(id);
            onDone(attachment);
          },
          () => {
            if (!signal.aborted) change(id, { failed: true });
          },
        );
      };
      set([
        ...store.getState(),
        { id, target, name: file.name || "file", percent: 0, failed: false },
      ]);
      send();
    },
    retry(id) {
      change(id, { percent: 0, failed: false });
      running.get(id)?.send();
    },
    remove,
    stop(target) {
      for (const each of store.getState())
        if (target === undefined || each.target === target) remove(each.id);
    },
  };
}
