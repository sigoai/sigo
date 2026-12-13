// Bot chat overlays: Bot home column or sheet on tablet/phone and the proof preview modals.
import type { ComponentProps } from "react";
import { View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { botChatStyles as styles } from "./bot-chat-styles.ts";
import { BotHomeContent, BotHomeSheet, type BotHomePanelProps } from "./bot-home-sheet.tsx";
import {
  LivePreviewModal,
  ProofDiffModal,
  ProofMediaModal,
  type ActiveLivePreviewGrant,
} from "./live-preview-sheet.tsx";

export interface BotChatHomeProps extends BotHomePanelProps {
  readonly tablet: boolean;
  readonly tabletOpen: boolean;
  readonly controller: ComponentProps<typeof BotHomeSheet>["controller"];
}

export interface BotChatProofsProps {
  readonly service: URL;
  readonly environmentId: string;
  readonly activePreview: ActiveLivePreviewGrant | undefined;
  readonly onClosePreview: () => void;
  readonly diff: Pick<
    ComponentProps<typeof ProofDiffModal>,
    "visible" | "loading" | "data" | "initialFilePath" | "error"
  >;
  readonly onCloseDiff: () => void;
  readonly media:
    | {
        readonly title: string;
        readonly media: ComponentProps<typeof ProofMediaModal>["media"];
        readonly initialMediaId?: string | undefined;
      }
    | undefined;
  readonly onCloseMedia: () => void;
}

function BotHome({ tablet, tabletOpen, controller, ...content }: BotChatHomeProps) {
  const colors = useThemeColors();
  if (tablet) {
    if (!tabletOpen) return null;
    return (
      <View
        testID="ipad-bot-home-column"
        style={[
          styles.tabletHomeColumn,
          {
            borderLeftColor: colors.lineHair,
            backgroundColor: colors.surfaceSidebar ?? colors.surfaceCanvas,
          },
        ]}
      >
        <BotHomeContent {...content} />
      </View>
    );
  }
  return <BotHomeSheet {...content} controller={controller} />;
}

export function BotChatOverlays({
  home,
  proofs,
}: {
  readonly home: BotChatHomeProps | null;
  readonly proofs: BotChatProofsProps;
}) {
  return (
    <>
      {home && <BotHome {...home} />}
      <LivePreviewModal
        service={proofs.service}
        environmentId={proofs.environmentId}
        grant={proofs.activePreview}
        onClose={proofs.onClosePreview}
      />
      <ProofDiffModal
        visible={proofs.diff.visible}
        loading={proofs.diff.loading}
        data={proofs.diff.data}
        initialFilePath={proofs.diff.initialFilePath}
        error={proofs.diff.error}
        onClose={proofs.onCloseDiff}
      />
      <ProofMediaModal
        visible={proofs.media !== undefined}
        title={proofs.media?.title ?? ""}
        media={proofs.media?.media ?? []}
        initialMediaId={proofs.media?.initialMediaId}
        onClose={proofs.onCloseMedia}
      />
    </>
  );
}
