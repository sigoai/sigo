import { formatBotRelativeTime, type BotDocument, type BotDocumentKind } from "@sigo/bots/contract";
import { FileText, Upload } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";

import { cn, toast } from "../../ui/index.ts";
import {
  formatBotMaterialImportRejection,
  formatBotMaterialImportSuccess,
  prepareBotMaterialImports,
  type BotMaterialFileInput,
} from "./bot-materials-import.ts";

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
  const ago = formatBotRelativeTime(doc.updatedAt, now);
  if (doc.kind === "soul") {
    return `Role and rules · ${doc.updatedBy === "user" ? "you edited" : `${botName} updated`} ${ago}`;
  }
  const notesLabel = memoryNoteCount === 1 ? "1 note saved" : `${memoryNoteCount} notes saved`;
  return `Memory · ${notesLabel} · ${ago}`;
}

/**
 * Rules and memory (`SOUL.md` & `MEMORY.md`) section inside Bot Home `Materials` tab.
 * Supports viewing/editing documents and importing local `SOUL.md` / `MEMORY.md` files
 * over the existing document save path.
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
    <section aria-label="Rules and memory" className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between px-1">
        <h3 className="m-0 text-body font-bold text-fg">Rules and memory</h3>
        <button
          type="button"
          data-slot="bot-materials-import-button"
          aria-label="Import SOUL.md or MEMORY.md"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-fill-regular px-2.5 text-caption font-medium text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Upload aria-hidden="true" className="size-3" />
          <span>{importing ? "Importing…" : "Import"}</span>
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
      </div>
      <div className="overflow-hidden rounded-card bg-fill-regular">
        {documents.map((doc, index) => (
          <button
            key={doc.kind}
            type="button"
            data-slot="bot-material-row"
            data-doc-kind={doc.kind}
            onClick={() => onOpenDocument(doc)}
            className={cn(
              "flex h-12 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
              index > 0 && "border-t border-line-hair",
            )}
          >
            <span className="grid size-7 flex-none place-items-center rounded-tile bg-surface-card text-fg-muted">
              <FileText aria-hidden="true" className="size-3.5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-mono text-label font-medium text-fg">
                {doc.fileName}
              </span>
              <span className="truncate text-caption text-fg-subtle">
                {formatDocumentMeta(doc, botName, memoryNoteCount, now)}
              </span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
