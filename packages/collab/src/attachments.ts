// Mobile only needs the attachment contract, without the rich-text editor runtime.
export { COLLAB_ATTACHMENT_MAX_BYTES } from "./schema-limits.ts";
export {
  isInlineAttachmentType,
  readWorkspaceAttachmentRoute,
  workspaceAttachmentPath,
} from "./schema-routes.ts";
