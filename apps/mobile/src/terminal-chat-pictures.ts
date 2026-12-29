import type { ChatTerminal } from "@sigo/conversations/client";
import { terminalImageNotice } from "@sigo/terminals/client";
import { MAX_TERMINAL_IMAGE_BYTES } from "@sigo/terminals/contract";
import { toByteArray } from "react-native-quick-base64";

import { useMessagePictures } from "./message-pictures.tsx";

/** The pictures of a message to an agent: saved next to its terminal (ADR-0027). */
export function useChatPictures({
  chat,
  enabled,
  accessSignal,
}: {
  readonly chat: ChatTerminal;
  readonly enabled: boolean;
  readonly accessSignal: AbortSignal | undefined;
}) {
  return useMessagePictures({
    destination: {
      owner: chat,
      limits: {
        count: { max: 4, problem: "A message takes up to four pictures." },
        size: { max: MAX_TERMINAL_IMAGE_BYTES, problem: terminalImageNotice.tooLarge },
      },
      async upload({ base64, mediaType }, signal) {
        const saved = await chat.putImage(toByteArray(base64), mediaType, signal);
        return "path" in saved ? { savedAs: saved.path } : { problem: saved.refusal.text };
      },
    },
    enabled,
    accessSignal,
  });
}
