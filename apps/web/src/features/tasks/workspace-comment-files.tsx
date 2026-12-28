import { isInlineAttachmentType } from "@sigo/collab/schema";
import type { ReactNode } from "react";

import { formatFileSize } from "../comments/comment-attachments.ts";
import { CommentFilesContext, type CommentFiles } from "../comments/comment-files.ts";
import { fetchWorkspaceAttachment, uploadWorkspaceAttachment } from "./task-attachments.ts";

/** The files of the comments of one Workspace, with the credential of the person who is signed in. */
export function WorkspaceCommentFiles({
  serviceOrigin,
  workspaceId,
  getToken,
  isOffline,
  children,
}: {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly getToken: () => Promise<string>;
  readonly isOffline: boolean;
  readonly children: ReactNode;
}) {
  const files: CommentFiles = {
    isOffline,
    async upload(file, options) {
      const uploaded = await uploadWorkspaceAttachment({
        ...options,
        file,
        serviceOrigin,
        workspaceId,
        getToken,
      });
      const isImage = isInlineAttachmentType(uploaded.contentType);
      return {
        name: uploaded.filename,
        url: uploaded.url,
        isImage,
        size: isImage ? undefined : formatFileSize(uploaded.byteLength),
      };
    },
    load: (attachmentPath, signal) =>
      fetchWorkspaceAttachment({ serviceOrigin, attachmentPath, getToken, signal }),
  };
  return <CommentFilesContext value={files}>{children}</CommentFilesContext>;
}
