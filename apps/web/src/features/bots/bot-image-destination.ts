import { attachmentUploads } from "@sigo/bots/client";
import {
  ATTACHMENT_OVER_SIZE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  TOO_MANY_ATTACHMENTS,
} from "@sigo/bots/contract";
import type { AttachmentPlace } from "@sigo/bots/headless";

import { IMAGE_TYPES } from "../../ui/lib/image-types.ts";
import type { ImageDestination } from "../../ui/use-composer-images.ts";

/** Images of a message to a Bot: Attachments that wait on its computer for the message (ADR-0124). */
export function botImageDestination(
  { target, ...conversation }: AttachmentPlace,
  { online, computerName }: { readonly online: boolean; readonly computerName: string },
): ImageDestination {
  const { upload, discard } = attachmentUploads(target.rpc, conversation, computerName);
  return {
    unsaved: "stays",
    reachable: online,
    limits: {
      types: IMAGE_TYPES,
      size: { max: MAX_ATTACHMENT_BYTES, problem: ATTACHMENT_OVER_SIZE },
      count: { max: MAX_MESSAGE_ATTACHMENTS, problem: TOO_MANY_ATTACHMENTS },
    },
    upload: (file, signal, id) =>
      upload(
        { name: file.name, read: async () => new Uint8Array(await file.arrayBuffer()) },
        signal,
        `web_${id}`,
      ),
    discard,
  };
}
