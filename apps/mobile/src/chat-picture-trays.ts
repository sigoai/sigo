import { createUploadTray } from "@sigo/bots/client";
import type { ChatTerminal } from "@sigo/conversations/client";

import type { PickedPicture, PictureTray } from "./picture-sources.ts";

const trays = new WeakMap<Pick<ChatTerminal, "store">, PictureTray>();

/** The pictures in the message field of a chat. Like its words, they stay when its page is left. */
export function chatPictureTray(chat: Pick<ChatTerminal, "store">): PictureTray {
  const known = trays.get(chat);
  if (known) return known;
  const tray = createUploadTray<PickedPicture>();
  trays.set(chat, tray);
  return tray;
}
