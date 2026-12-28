import { Ellipsis } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  toast,
} from "../../ui/index.ts";
import {
  formatBotMaterialImportRejection,
  formatBotMaterialImportSuccess,
  prepareBotMaterialImports,
  type BotMaterialFileInput,
  type SaveBotDocumentFn,
} from "./bot-materials-import.ts";

async function runMaterialFileImport(
  files: readonly BotMaterialFileInput[],
  onSaveDocument: SaveBotDocumentFn,
): Promise<void> {
  const { accepted, rejected } = await prepareBotMaterialImports(files);
  const failedNames: string[] = [];
  let savedCount = 0;

  for (const item of accepted) {
    try {
      await onSaveDocument(item.kind, item.content);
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

/** The `⋯` of Rules and Memory: Import saves a file from this computer over the text. */
export function BotDocumentMenu({
  title,
  saving,
  onSaveDocument,
}: {
  readonly title: string;
  readonly saving: boolean;
  readonly onSaveDocument: SaveBotDocumentFn;
}) {
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    setImporting(true);
    try {
      await runMaterialFileImport(files, onSaveDocument);
    } finally {
      setImporting(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`More for ${title}`} className="right-rail-icon-btn">
            <Ellipsis aria-hidden="true" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            data-slot="bot-materials-import-button"
            disabled={saving || importing}
            onSelect={() => fileInputRef.current?.click()}
          >
            {importing ? "Importing…" : "Import…"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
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
  );
}
