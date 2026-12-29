import type { ChatTerminal } from "@sigo/conversations/client";

import { IMAGE_TYPES } from "./lib/image-types.ts";
import type { ImageDestination } from "./use-composer-images.ts";

/** Images of a message to an agent: saved next to its terminal, which checks their size itself (ADR-0027). */
export function chatImageDestination(chat: Pick<ChatTerminal, "putImage">): ImageDestination {
  return {
    unsaved: "leaves",
    reachable: true,
    limits: { types: IMAGE_TYPES },
    async upload(file, signal) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await chat.putImage(bytes, file.type, signal);
      return "path" in saved ? { savedAs: saved.path } : { problem: saved.refusal.text };
    },
  };
}
