import type { BotDocument, BotDocumentKind } from "@sigo/bots/contract";
import { Book, ChevronRight, FileText } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";

import { cn, INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS, toast } from "../../ui/index.ts";
import { botDocumentTitle } from "./bot-document-view.tsx";
import { BOT_HOME_FILE_TAG_CLASS, BOT_HOME_GROUP_ROW_CLASS, formatAgo } from "./bot-home-card.tsx";
import {
  formatBotMaterialImportRejection,
  formatBotMaterialImportSuccess,
  prepareBotMaterialImports,
  type BotMaterialFileInput,
} from "./bot-materials-import.ts";
import { BOT_SETTINGS_TEXT_ACTION_CLASS, BotSettingsSection } from "./bot-settings-section.tsx";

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

function formatDocumentMeta(
  doc: BotDocument,
  botName: string,
  memoryNoteCount: number,
  now: number,
): string {
  const changed = `${doc.updatedBy === "user" ? "You edited" : `${botName} updated`} ${formatAgo(doc.updatedAt, now)}`;
  if (doc.kind === "soul") return changed;
  const notes = memoryNoteCount === 1 ? "1 note" : `${memoryNoteCount} notes`;
  return `${notes} · ${changed}`;
}

/**
 * Rules and memory section of Bot home's Materials tab (decision 0142): "Rules" (`SOUL.md`) and
 * "Memory" (`MEMORY.md`) rows that open the document view, and "Import", which saves local
 * `SOUL.md` / `MEMORY.md` files over the matching document.
 */
export function BotMaterialsSection({
  botName,
  memoryNoteCount,
  documents,
  now,
  savingDocument,
  onOpenDocument,
  onSaveDocument,
}: {
  readonly botName: string;
  readonly memoryNoteCount: number;
  readonly documents: readonly BotDocument[];
  readonly now: number;
  readonly savingDocument: boolean;
  readonly onOpenDocument: (doc: BotDocument) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
}) {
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
      label="Rules and memory"
      description={`${botName} reads both before every task.`}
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
            {importing ? "Importing…" : "Import"}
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
      <div className={INSET_GROUP_CLASS}>
        {documents.map((doc, index) => (
          <button
            key={doc.kind}
            type="button"
            data-slot="bot-material-row"
            data-doc-kind={doc.kind}
            onClick={() => onOpenDocument(doc)}
            className={cn(
              BOT_HOME_GROUP_ROW_CLASS,
              "cursor-pointer border-0 bg-transparent",
              index > 0 && INSET_GROUP_DIVIDER_CLASS,
            )}
          >
            <span className="grid w-4 flex-none place-items-center text-fg-subtle">
              {doc.kind === "soul" ? (
                <FileText aria-hidden="true" className="size-3.75" />
              ) : (
                <Book aria-hidden="true" className="size-3.75" />
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body text-fg">
                {botDocumentTitle(doc)}{" "}
                <span className={cn(BOT_HOME_FILE_TAG_CLASS, "ml-0.5")}>{doc.fileName}</span>
              </span>
              <span className="truncate text-label text-fg-muted">
                {formatDocumentMeta(doc, botName, memoryNoteCount, now)}
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
          </button>
        ))}
      </div>
    </BotSettingsSection>
  );
}
