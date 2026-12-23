// Bot chat proof surfaces: live preview, file diff, and media modal state for delivery cards.
import type { BotProofMedia, GetProofDiffResponse } from "@sigo/bots/contract";
import { useState } from "react";

import { PREVIEW_NOT_OPENED } from "./bot-delivery-copy.ts";
import type { ActiveLivePreviewGrant } from "./live-preview-sheet.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";

export interface BotChatDiffState {
  readonly visible: boolean;
  readonly loading: boolean;
  readonly data?: GetProofDiffResponse | undefined;
  readonly initialFilePath?: string | undefined;
  readonly error?: string | undefined;
}

export interface BotChatMediaState {
  readonly title: string;
  readonly media: readonly BotProofMedia[];
  readonly initialMediaId?: string | undefined;
}

export function useBotChatProofModals({
  conversation,
  setNotice,
}: {
  readonly conversation: BotConversationActions;
  readonly setNotice: (notice: string | null) => void;
}) {
  const [activePreview, setActivePreview] = useState<ActiveLivePreviewGrant | undefined>(undefined);
  const [diffState, setDiffState] = useState<BotChatDiffState>({ visible: false, loading: false });
  const [mediaState, setMediaState] = useState<BotChatMediaState | undefined>(undefined);

  async function openPreview(proofId: string, wake: boolean) {
    setNotice(null);
    try {
      const res = await conversation.openPreview(proofId, wake);
      if (res.ok) setActivePreview(res);
      else setNotice(res.note ?? "Live preview is not ready.");
    } catch {
      setNotice(PREVIEW_NOT_OPENED);
    }
  }

  async function openFileDiff(proofId: string, filePath?: string) {
    setDiffState({
      visible: true,
      loading: true,
      ...(filePath !== undefined && { initialFilePath: filePath }),
    });
    try {
      const data = await conversation.fetchDiff(proofId, filePath);
      setDiffState({
        visible: true,
        loading: false,
        data,
        ...(filePath !== undefined && { initialFilePath: filePath }),
      });
    } catch {
      setDiffState({
        visible: true,
        loading: false,
        error: "Could not load diff. Please try again.",
      });
    }
  }

  function openMedia(title: string, media: readonly BotProofMedia[], mediaId?: string) {
    setMediaState({ title, media, ...(mediaId !== undefined && { initialMediaId: mediaId }) });
  }

  return {
    activePreview,
    diffState,
    mediaState,
    openPreview,
    openFileDiff,
    openMedia,
    closePreview: () => setActivePreview(undefined),
    closeDiff: () => setDiffState({ visible: false, loading: false }),
    closeMedia: () => setMediaState(undefined),
  };
}
