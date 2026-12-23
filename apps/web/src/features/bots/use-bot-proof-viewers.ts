import type { BotDeliveryProof, BotProofMedia } from "@sigo/bots/contract";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import type { ProofDiffViewerData } from "./bot-proof-viewers.tsx";
import type { useBotConversation } from "./bots-api.ts";
import { launchAuthenticatedPreview } from "./live-preview-launch.ts";

type ProofViewerController = Pick<
  ReturnType<typeof useBotConversation>,
  "fetchProofDiff" | "openPreview"
>;

export interface BotChatDiffViewer {
  readonly proofId: string;
  readonly initialFilePath?: string | undefined;
  readonly data?: ProofDiffViewerData | undefined;
  readonly loading: boolean;
  readonly error?: string | undefined;
}

export interface BotChatMediaViewer {
  readonly title: string;
  readonly media: readonly BotProofMedia[];
  readonly initialMediaId?: string | undefined;
}

interface UseBotProofViewersOptions {
  readonly environmentId: string;
  readonly botId: string;
  readonly workbench: EnvironmentSession;
  readonly desktopHost: DesktopHost | undefined;
  readonly conversation: ProofViewerController;
  readonly proofs: readonly BotDeliveryProof[];
}

/**
 * Proof viewer state shared by the conversation timeline, delivery cards, and Bot home panel:
 * diff dialog data, delivery media viewer, and the Live Preview launch state.
 */
export function useBotProofViewers({
  environmentId,
  botId,
  workbench,
  desktopHost,
  conversation,
  proofs,
}: UseBotProofViewersOptions) {
  const [diffViewer, setDiffViewer] = useState<BotChatDiffViewer | undefined>(undefined);
  const [mediaViewer, setMediaViewer] = useState<BotChatMediaViewer | undefined>(undefined);
  const [previewBusyProofId, setPreviewBusyProofId] = useState<string | null>(null);

  const proofsById = new Map(proofs.map((proof) => [proof.id, proof]));

  function handleOpenDiff(proofId: string, initialFilePath?: string) {
    const cached = proofsById.get(proofId);
    setDiffViewer({
      proofId,
      ...(initialFilePath !== undefined && { initialFilePath }),
      ...(cached && {
        data: {
          proofId: cached.id,
          taskNumber: cached.taskNumber,
          title: cached.title,
          additions: cached.additions,
          deletions: cached.deletions,
          totalFiles: cached.totalFiles,
          files: cached.files,
        },
      }),
      loading: true,
    });
    void conversation
      .fetchProofDiff(proofId)
      .then((res) => {
        setDiffViewer((current) =>
          current?.proofId === proofId ? { ...current, data: res, loading: false } : current,
        );
      })
      .catch(() => {
        setDiffViewer((current) =>
          current?.proofId === proofId
            ? {
                ...current,
                loading: false,
                ...(current.data === undefined && {
                  error: "Could not load diff. Please retry.",
                }),
              }
            : current,
        );
      });
  }

  function handleOpenLivePreview(proofId: string, wake: boolean) {
    if (desktopHost) {
      const proof = proofsById.get(proofId);
      const title = proof?.preview.title ?? proof?.title ?? "Live preview";
      desktopHost.openLivePreview({ environmentId, botId, proofId, title, wake });
      return;
    }
    setPreviewBusyProofId(proofId);
    conversation.openPreview.mutate(
      { proofId, wake },
      {
        onSuccess(res) {
          setPreviewBusyProofId(null);
          if (res.ok) {
            void launchAuthenticatedPreview({
              grant: res,
              environmentId,
              workbench,
            }).catch(() => {
              toast.error("Could not open Live Preview.");
            });
          } else if (res.reason === "not_previewable") {
            toast.info(res.note ?? "This change is not previewable.");
          } else if (res.reason === "asleep") {
            toast.info(res.note ?? "Preview is asleep. Use Wake and preview.");
          } else {
            toast.error(res.note ?? "Could not open Live Preview.");
          }
        },
        onError() {
          setPreviewBusyProofId(null);
          toast.error("Could not open Live Preview. Please try again.");
        },
      },
    );
  }

  return {
    diffViewer,
    setDiffViewer,
    mediaViewer,
    setMediaViewer,
    previewBusyProofId,
    proofsById,
    handleOpenDiff,
    handleOpenLivePreview,
  };
}
