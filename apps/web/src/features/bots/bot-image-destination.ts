import { attachmentUploads } from "@sigo/bots/client";
import {
  ATTACHMENT_OVER_SIZE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  TOO_MANY_ATTACHMENTS,
} from "@sigo/bots/contract";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";

import type { ComposerLimits, ImageDestination } from "../../ui/use-composer-images.ts";

export const BOT_ATTACHMENTS: ComposerLimits = {
  size: { max: MAX_ATTACHMENT_BYTES, problem: ATTACHMENT_OVER_SIZE },
  count: { max: MAX_MESSAGE_ATTACHMENTS, problem: TOO_MANY_ATTACHMENTS },
};

/** Images and files of a message to a Bot: Attachments that wait on its computer for the message (ADR-0124). */
export function botImageDestination(
  rpc: DaemonRpcClient,
  conversation: { readonly botId: string; readonly conversationId: string },
  computerName: string,
): ImageDestination {
  const { upload, discard } = attachmentUploads(rpc, conversation, computerName);
  return {
    upload: (file, signal, id) =>
      upload(
        { name: file.name, read: async () => new Uint8Array(await file.arrayBuffer()) },
        signal,
        `web_${id}`,
      ),
    discard,
  };
}
