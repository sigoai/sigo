// Opens the Live Previews of a Bot's results inside the app.
import type { LivePreviewTarget } from "@sigo/bots/headless";
import { useState } from "react";

import { PREVIEW_NOT_OPENED } from "./bot-delivery-copy.ts";
import type { ActiveLivePreviewGrant } from "./live-preview-sheet.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";

export function useLivePreview({
  conversation,
  setNotice,
}: {
  readonly conversation: Pick<BotConversationActions, "openPreview" | "previewBusy">;
  readonly setNotice: (notice: string | null) => void;
}) {
  const [grant, setGrant] = useState<ActiveLivePreviewGrant>();

  async function open({ attemptId, preview }: LivePreviewTarget) {
    if (conversation.previewBusy) return;
    setNotice(null);
    try {
      const res = await conversation.openPreview(attemptId, preview.asleep);
      if (res.ok) setGrant(res);
      else setNotice(res.note ?? "Live preview is not ready.");
    } catch {
      setNotice(PREVIEW_NOT_OPENED);
    }
  }

  return { grant, open, close: () => setGrant(undefined) };
}
