import {
  formatBotRelativeTime,
  type BotDocument,
  type BotDocumentKind,
  type BotSummary,
  type LocalTaskResultRow,
} from "@sigo/bots/contract";
import { resultChanges, type LivePreviewTarget, type ReviewChangesRef } from "@sigo/bots/headless";
import { MonitorPlay } from "lucide-react";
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

/** One result: its changes, and the preview that came with it. */
function ResultRow({
  result,
  now,
  previewBusy,
  onOpenChanges,
  onOpenPreview,
}: {
  readonly result: LocalTaskResultRow;
  readonly now: number;
  readonly previewBusy: boolean;
  /** Undefined when Sigo captured no files. */
  readonly onOpenChanges: (() => void) | undefined;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const { captured, preview, presentedAt, revision, title } = result;
  return (
    <div
      data-slot="bot-result-row"
      data-task-id={result.taskId}
      className={`${BOT_SETTINGS_ROW_CLASS} relative gap-1 transition-colors has-[>[data-row-link]:enabled]:hover:bg-fill-hover has-[>[data-row-link]:focus-visible]:ring-2 has-[>[data-row-link]:focus-visible]:ring-line-focus has-[>[data-row-link]:focus-visible]:ring-inset`}
    >
      <button
        type="button"
        data-row-link=""
        disabled={!onOpenChanges}
        onClick={onOpenChanges}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent p-0 text-left text-fg outline-none after:absolute after:inset-0 disabled:cursor-default"
      >
        <BotSettingsRowText
          title={title}
          sub={`r${revision} · ${formatBotRelativeTime(presentedAt, now)}`}
        />
        {captured && (
          <span className="flex-none text-label tabular-nums">
            <span className="text-fg-diff-added">+{captured.addedLines}</span>{" "}
            <span className="text-fg-diff-removed">−{captured.removedLines}</span>
          </span>
        )}
      </button>
      {preview && onOpenPreview && (
        <button
          type="button"
          data-slot="bot-result-preview"
          aria-label={preview.asleep ? `Wake and open ${preview.title}` : `Open ${preview.title}`}
          title={preview.title}
          disabled={previewBusy}
          onClick={onOpenPreview}
          className="right-rail-icon-btn relative"
        >
          <MonitorPlay aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  );
}

/** Materials (DeskBotMaterials `view=list|listNew`): results, what the Bot knows, and its skills. */
export function BotHomeMaterialsTab({
  environmentId,
  bot,
  results,
  busyPreviewAttemptId,
  documents,
  savingDocument,
  skillsSection,
  outsideSection,
  onOpenDocument,
  onSaveDocument,
  onOpenChanges,
  onOpenPreview,
}: {
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly results: readonly LocalTaskResultRow[];
  readonly busyPreviewAttemptId?: string | undefined;
  readonly documents: readonly BotDocument[];
  readonly savingDocument: boolean;
  readonly skillsSection: ReactNode;
  readonly outsideSection: ReactNode;
  readonly onOpenDocument: (doc: BotDocumentKind) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  /** Undefined while the computer cannot be reached. */
  readonly onOpenPreview?: ((target: LivePreviewTarget) => void) | undefined;
}) {
  const now = useNow();
  const [allShown, setAllShown] = useState(false);
  const shown = allShown ? results : results.slice(0, RECENT_RESULTS);

  return (
    <div className="flex flex-col gap-5.5">
      <BotSettingsSection label="Results" data-slot="bot-materials-delivery">
        {results.length === 0 && (
          <BotSettingsNote>What {bot.name} finishes shows up here.</BotSettingsNote>
        )}
        {shown.map((result) => {
          const { attemptId, preview } = result;
          const changes = resultChanges(result);
          return (
            <ResultRow
              key={attemptId}
              result={result}
              now={now}
              previewBusy={busyPreviewAttemptId === attemptId}
              onOpenChanges={changes && (() => onOpenChanges(changes))}
              onOpenPreview={
                preview && onOpenPreview && (() => onOpenPreview({ attemptId, preview }))
              }
            />
          );
        })}
        {shown.length < results.length && (
          <ShowAllRow
            count={results.length}
            slot="bot-results-show-all"
            onShow={() => setAllShown(true)}
          />
        )}
      </BotSettingsSection>

      {outsideSection}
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
