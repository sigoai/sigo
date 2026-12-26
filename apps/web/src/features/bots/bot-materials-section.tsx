import type { BotDocument, BotDocumentKind } from "@sigo/bots/contract";
import { ChevronRight } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";

import { toast } from "../../ui/index.ts";
import { useUnsavedBotDocuments } from "./bot-document-drafts.ts";
import { botDocumentTitle } from "./bot-document-view.tsx";
import { BotHomeUnsavedMarker } from "./bot-home-card.tsx";
import {
  formatBotMaterialImportRejection,
  formatBotMaterialImportSuccess,
  prepareBotMaterialImports,
  type BotMaterialFileInput,
} from "./bot-materials-import.ts";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "./bot-settings-section.tsx";

export interface SaveBotDocumentOptions {
  readonly silent?: boolean | undefined;
}

export type SaveBotDocumentFn = (
  kind: BotDocumentKind,
  content: string,
  options?: SaveBotDocumentOptions,
) => Promise<void>;

async function runMaterialFileImport(
  files: readonly BotMaterialFileInput[],
  onSaveDocument: SaveBotDocumentFn,
): Promise<void> {
  const { accepted, rejected } = await prepareBotMaterialImports(files);
  const failedNames: string[] = [];
  let savedCount = 0;

  for (const item of accepted) {
    try {
      await onSaveDocument(item.kind, item.content, { silent: true });
      savedCount += 1;
    } catch {
      // Continue saving remaining accepted files and surface failures after the loop.
      failedNames.push(item.fileName);
    }
  }

  if (savedCount > 0) {
    toast.success(formatBotMaterialImportSuccess(savedCount));
  }
  const rejectionMessage = formatBotMaterialImportRejection(rejected);
  if (rejectionMessage) {
    toast.error(rejectionMessage);
  }
  if (failedNames.length > 0) {
    toast.error(`Could not save ${failedNames.join(", ")}. Please try again.`);
  }
}

const DOCUMENT_ORDER: readonly BotDocumentKind[] = ["soul", "memory"];

function documentSummary(doc: BotDocument, botName: string, memoryNoteCount: number): string {
  if (doc.kind === "soul") {
    return doc.content.trim() === ""
      ? "Nothing yet. Write what it must and must not do."
      : "What it must and must not do";
  }
  if (memoryNoteCount === 0) return `${botName} writes down here what it learns`;
  return memoryNoteCount === 1
    ? "1 thing it has learned"
    : `${memoryNoteCount} things it has learned`;
}

/**
 * What the Bot knows (DeskBotMaterials `view=list`): Rules (`SOUL.md`) and Memory (`MEMORY.md`), which
 * open as pages, and Import, which saves local files over them.
 */
export function BotMaterialsSection({
  environmentId,
  botId,
  botName,
  memoryNoteCount,
  documents,
  savingDocument,
  onOpenDocument,
  onSaveDocument,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly memoryNoteCount: number;
  readonly documents: readonly BotDocument[];
  readonly savingDocument: boolean;
  readonly onOpenDocument: (doc: BotDocumentKind) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
}) {
  const unsaved = useUnsavedBotDocuments({ environmentId, botId }, documents);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const busy = savingDocument || importing;

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    event.target.value = "";
    setImporting(true);
    try {
      await runMaterialFileImport(files, onSaveDocument);
    } finally {
      setImporting(false);
    }
  }

  return (
    <BotSettingsSection
      label={`What ${botName} knows`}
      data-slot="bot-materials-knowledge"
      action={
        <>
          <button
            type="button"
            data-slot="bot-materials-import-button"
            aria-label="Import SOUL.md or MEMORY.md"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className={BOT_SETTINGS_TEXT_ACTION_CLASS}
          >
            {importing ? "Importing…" : "Import…"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".md,text/markdown"
            tabIndex={-1}
            data-slot="bot-materials-import-input"
            aria-label="Import SOUL.md or MEMORY.md files"
            onChange={(event) => void handleFileChange(event)}
            className="sr-only"
          />
        </>
      }
    >
      {DOCUMENT_ORDER.flatMap((kind) => documents.filter((doc) => doc.kind === kind)).map((doc) => (
        <button
          key={doc.kind}
          type="button"
          data-slot="bot-material-row"
          data-doc-kind={doc.kind}
          title={doc.fileName}
          onClick={() => onOpenDocument(doc.kind)}
          className={BOT_SETTINGS_ROW_BUTTON_CLASS}
        >
          <BotSettingsRowText
            title={botDocumentTitle(doc)}
            sub={documentSummary(doc, botName, memoryNoteCount)}
          />
          {unsaved.includes(doc.kind) && <BotHomeUnsavedMarker />}
          <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
        </button>
      ))}
    </BotSettingsSection>
  );
}
