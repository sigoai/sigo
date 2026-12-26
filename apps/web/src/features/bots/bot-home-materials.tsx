import {
  formatBotRelativeTime,
  formatDeliveryMaterialsSummary,
  type BotDeliveryProof,
  type BotDocument,
  type BotDocumentKind,
  type BotSummary,
} from "@sigo/bots/contract";
import { Image, MonitorPlay } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useNow } from "../../ui/lib/clock.tsx";
import { BotMaterialsSection, type SaveBotDocumentFn } from "./bot-materials-section.tsx";
import {
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
  BotSettingsSection,
  ShowAllRow,
} from "./bot-settings-section.tsx";

/** Results shown before "Show all". */
const RECENT_RESULTS = 2;

/** One finished task: its changes, and the preview and pictures that came with it. */
function ResultRow({
  proof,
  now,
  onOpenDiff,
  onOpenMedia,
  onOpenPreview,
}: {
  readonly proof: BotDeliveryProof;
  readonly now: number;
  readonly onOpenDiff: () => void;
  readonly onOpenMedia: () => void;
  readonly onOpenPreview: () => void;
}) {
  const previewTitle = proof.preview.title ?? `Live preview #${proof.taskNumber}`;
  const mediaTitle = formatDeliveryMaterialsSummary(proof);
  return (
    <div
      data-slot="bot-result-row"
      data-proof-id={proof.id}
      className={`${BOT_SETTINGS_ROW_CLASS} relative gap-1 transition-colors hover:bg-fill-hover has-[>[data-row-link]:focus-visible]:ring-2 has-[>[data-row-link]:focus-visible]:ring-line-focus has-[>[data-row-link]:focus-visible]:ring-inset`}
    >
      <button
        type="button"
        data-row-link=""
        data-slot="bot-delivery-material-row"
        data-material-kind="pr"
        onClick={onOpenDiff}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none after:absolute after:inset-0"
      >
        <BotSettingsRowText
          title={proof.title}
          sub={`${proof.prLabel ?? `#${proof.taskNumber}`} · ${formatBotRelativeTime(proof.createdAt, now)}`}
        />
        <span className="flex-none text-label tabular-nums">
          <span className="text-fg-diff-added">+{proof.additions}</span>{" "}
          <span className="text-fg-diff-removed">−{proof.deletions}</span>
        </span>
      </button>
      {proof.preview.state !== "unavailable" && (
        <button
          type="button"
          data-slot="bot-delivery-material-row"
          data-material-kind="preview"
          aria-label={previewTitle}
          title={previewTitle}
          onClick={onOpenPreview}
          className="right-rail-icon-btn relative"
        >
          <MonitorPlay aria-hidden="true" className="size-4" />
        </button>
      )}
      {proof.media.length > 0 && (
        <button
          type="button"
          data-slot="bot-delivery-material-row"
          data-material-kind="media"
          aria-label={mediaTitle}
          title={mediaTitle}
          onClick={onOpenMedia}
          className="right-rail-icon-btn relative"
        >
          <Image aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  );
}

/** Materials (DeskBotMaterials `view=list|listNew`): results, what the Bot knows, and its skills. */
export function BotHomeMaterialsTab({
  environmentId,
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
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly proofs: readonly BotDeliveryProof[];
  readonly documents: readonly BotDocument[];
  readonly savingDocument: boolean;
  readonly skillsSection: ReactNode;
  readonly onOpenDocument: (doc: BotDocumentKind) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onOpenProofDiff?: ((proof: BotDeliveryProof) => void) | undefined;
  readonly onOpenProofMedia?: ((proof: BotDeliveryProof) => void) | undefined;
  readonly onOpenProofPreview?: ((proof: BotDeliveryProof) => void) | undefined;
}) {
  const now = useNow();
  const [allShown, setAllShown] = useState(false);
  const results = allShown ? proofs : proofs.slice(0, RECENT_RESULTS);

  return (
    <div className="flex flex-col gap-5.5">
      <BotSettingsSection label="Results" data-slot="bot-materials-delivery">
        {proofs.length === 0 && (
          <BotSettingsNote>What {bot.name} finishes shows up here.</BotSettingsNote>
        )}
        {results.map((proof) => (
          <ResultRow
            key={proof.id}
            proof={proof}
            now={now}
            onOpenDiff={() => onOpenProofDiff?.(proof)}
            onOpenMedia={() => onOpenProofMedia?.(proof)}
            onOpenPreview={() => onOpenProofPreview?.(proof)}
          />
        ))}
        {results.length < proofs.length && (
          <ShowAllRow
            count={proofs.length}
            slot="bot-results-show-all"
            onShow={() => setAllShown(true)}
          />
        )}
      </BotSettingsSection>

      <BotMaterialsSection
        environmentId={environmentId}
        botId={bot.id}
        botName={bot.name}
        memoryNoteCount={bot.memoryNoteCount}
        documents={documents}
        savingDocument={savingDocument}
        onOpenDocument={onOpenDocument}
        onSaveDocument={onSaveDocument}
      />
      {skillsSection}
    </div>
  );
}
