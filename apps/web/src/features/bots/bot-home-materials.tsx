import {
  formatBotRelativeTime,
  formatDeliveryMaterialsSummary,
  type BotDeliveryProof,
  type BotDocument,
  type BotSummary,
} from "@sigo/bots/contract";
import { GitPullRequest, Image, Lock } from "lucide-react";
import type { ReactNode } from "react";

import { cn, INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS } from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";
import { BOT_HOME_GROUP_ROW_CLASS } from "./bot-home-card.tsx";
import { BotMaterialsSection, type SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotSettingsSection } from "./bot-settings-section.tsx";

/**
 * Materials tab of the Bot home panel (DeskBotMaterials `view=list`, decision 0142): Delivery
 * evidence, Rules and memory, and the Skills section passed in by the panel, 24px apart.
 */
export function BotHomeMaterialsTab({
  bot,
  proofs,
  documents,
  savingDocument,
  skillsSection,
  onOpenDocument,
  onSaveDocument,
  onOpenProofDiff,
  onOpenProofMedia,
  onOpenProofPreview,
}: {
  readonly bot: BotSummary;
  readonly proofs: readonly BotDeliveryProof[];
  readonly documents: readonly BotDocument[];
  readonly savingDocument: boolean;
  readonly skillsSection: ReactNode;
  readonly onOpenDocument: (doc: BotDocument) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onOpenProofDiff?: ((proof: BotDeliveryProof) => void) | undefined;
  readonly onOpenProofMedia?: ((proof: BotDeliveryProof) => void) | undefined;
  readonly onOpenProofPreview?: ((proof: BotDeliveryProof) => void) | undefined;
}) {
  const now = useNow();
  const deliveryMaterials = proofs.flatMap((proof) => {
    const ago = formatBotRelativeTime(proof.createdAt, now);
    const items: Array<{
      readonly id: string;
      readonly kind: "pr" | "preview" | "media";
      readonly title: string;
      readonly meta: string;
      readonly proof: BotDeliveryProof;
    }> = [];
    items.push({
      id: `${proof.id}:pr`,
      kind: "pr",
      title: proof.prLabel ? `${proof.prLabel} ${proof.title}` : proof.title,
      meta: `#${proof.taskNumber} · ${ago}`,
      proof,
    });
    if (proof.preview.state !== "unavailable") {
      items.push({
        id: `${proof.id}:preview`,
        kind: "preview",
        title: proof.preview.title ?? `Live preview #${proof.taskNumber}`,
        meta: `#${proof.taskNumber} · ${proof.preview.environmentKind === "cloud" ? "cloud environment" : "local environment"}`,
        proof,
      });
    }
    if (proof.media.length > 0) {
      items.push({
        id: `${proof.id}:media`,
        kind: "media",
        title: formatDeliveryMaterialsSummary(proof),
        meta: `#${proof.taskNumber} · ${ago}`,
        proof,
      });
    }
    return items;
  });

  return (
    <div className="flex flex-col gap-6">
      {deliveryMaterials.length > 0 && (
        <BotSettingsSection label="Delivery evidence" data-slot="bot-materials-delivery">
          <div className={INSET_GROUP_CLASS}>
            {deliveryMaterials.map((item, index) => (
              <button
                key={item.id}
                type="button"
                data-slot="bot-delivery-material-row"
                data-material-kind={item.kind}
                data-proof-id={item.proof.id}
                onClick={() => {
                  if (item.kind === "preview") onOpenProofPreview?.(item.proof);
                  else if (item.kind === "media") onOpenProofMedia?.(item.proof);
                  else onOpenProofDiff?.(item.proof);
                }}
                className={cn(
                  BOT_HOME_GROUP_ROW_CLASS,
                  "cursor-pointer border-0 bg-transparent",
                  index > 0 && INSET_GROUP_DIVIDER_CLASS,
                )}
              >
                <span className="grid w-4 flex-none place-items-center">
                  {item.kind === "preview" ? (
                    <Lock aria-hidden="true" className="size-3.75 text-accent" />
                  ) : item.kind === "media" ? (
                    <Image aria-hidden="true" className="size-3.75 text-fg-muted" />
                  ) : (
                    <GitPullRequest aria-hidden="true" className="size-3.75 text-status-done" />
                  )}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body text-fg">{item.title}</span>
                  <span className="truncate text-label text-fg-muted">{item.meta}</span>
                </span>
              </button>
            ))}
          </div>
        </BotSettingsSection>
      )}

      <BotMaterialsSection
        botName={bot.name}
        memoryNoteCount={bot.memoryNoteCount}
        documents={documents}
        now={now}
        savingDocument={savingDocument}
        onOpenDocument={onOpenDocument}
        onSaveDocument={onSaveDocument}
      />
      {skillsSection}
    </div>
  );
}
