import type { ChatTerminal } from "@sigo/conversations/client";

import type { ImageDestination } from "./chat-composer-images.tsx";

/** Images of a message to an agent: saved next to its terminal, which checks their size itself (ADR-0027). */
export function chatImageDestination(chat: Pick<ChatTerminal, "putImage">): ImageDestination {
  return {
    limits: { types: ["image/png", "image/jpeg", "image/gif", "image/webp"] },
    async upload(file, signal) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await chat.putImage(bytes, file.type, signal);
      return "path" in saved ? { savedAs: saved.path } : { problem: saved.refusal.text };
    },
  };
}
