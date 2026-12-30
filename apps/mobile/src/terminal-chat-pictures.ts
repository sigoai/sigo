import { createUploadTray, type SavedItem } from "@sigo/bots/client";
import type { ChatTerminal } from "@sigo/conversations/client";
import { terminalImageNotice } from "@sigo/terminals/client";
import { MAX_TERMINAL_IMAGE_BYTES } from "@sigo/terminals/contract";
import { useEffect, useState, type ReactNode } from "react";

import { useMessagePictures } from "./message-pictures.tsx";
import type { PickedPicture, TrayPicture } from "./picture-sources.ts";
import type { ChatPicture, ChatPictureDraft } from "./ui/index.ts";

export const TERMINAL_PICTURE_LIMITS = {
  count: { max: 4, problem: "A message takes up to four pictures." },
  size: { max: MAX_TERMINAL_IMAGE_BYTES, problem: terminalImageNotice.tooLarge },
};

/** The pictures of a message to an agent: saved next to its terminal (ADR-0027). They go with the page. */
export function useChatPictures({
  chat,
  enabled,
  accessSignal,
}: {
  readonly chat: ChatTerminal;
  readonly enabled: boolean;
  readonly accessSignal: AbortSignal | undefined;
}): { readonly pictures: ChatPictureDraft | undefined; readonly sheet: ReactNode } {
  const [tray] = useState(() => createUploadTray<PickedPicture>());
  useEffect(() => {
    if (accessSignal?.aborted) {
      tray.clear();
      return;
    }
    tray.connect({
      async upload({ read, mediaType }, signal) {
        const saved = await chat.putImage(await read(), mediaType, signal);
        return "path" in saved ? { savedAs: saved.path } : { problem: saved.refusal.text };
      },
    });
    const revoke = () => {
      tray.connect(undefined);
      tray.clear();
    };
    accessSignal?.addEventListener("abort", revoke, { once: true });
    return () => {
      accessSignal?.removeEventListener("abort", revoke);
      tray.connect(undefined);
    };
  }, [tray, chat, accessSignal]);

  const picked = useMessagePictures({
    tray,
    form: "jpeg",
    limits: TERMINAL_PICTURE_LIMITS,
    accessSignal,
  });
  const { items, sheet, add, remove } = picked;
  const unsaved = items.findLast((item) => item.state === "unsaved");

  /** Takes them out for a message, and returns what puts them back. */
  function take() {
    const batch = items.filter((item): item is SavedItem<PickedPicture> => item.state === "saved");
    tray.clear();
    return () => {
      if (tray.items.getState().length === 0) tray.restore(batch);
    };
  }

  return {
    pictures: enabled
      ? {
          items: items.map(asChatPicture),
          take,
          remove,
          add,
          problem: picked.problem || (unsaved?.problem ?? ""),
        }
      : undefined,
    sheet,
  };
}

function asChatPicture(picture: TrayPicture): ChatPicture {
  return {
    id: picture.id,
    uri: picture.picked.uri,
    failed: picture.state === "unsaved",
    savedAs: picture.state === "saved" ? picture.savedAs : undefined,
  };
}
