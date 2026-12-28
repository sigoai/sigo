import { createContext } from "react";

import type { UploadCommentFile } from "./comment-uploads.ts";

/** How the comments below reach the files of their Workspace. Without it they only name them. */
export interface CommentFiles {
  readonly isOffline: boolean;
  readonly upload: UploadCommentFile;
  readonly load: (url: string, signal?: AbortSignal) => Promise<Blob>;
}

export const CommentFilesContext = createContext<CommentFiles | null>(null);
