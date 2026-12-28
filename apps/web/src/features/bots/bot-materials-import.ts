import { MAX_BOT_DOCUMENT_CHARS, type BotDocumentKind } from "@sigo/bots/contract";

/** Saves the text of Rules (`soul`) or Memory. Rejects when the computer did not keep it. */
export type SaveBotDocumentFn = (kind: BotDocumentKind, content: string) => Promise<void>;

export interface BotMaterialFileInput {
  readonly name: string;
  text(): Promise<string>;
}

export interface MatchedBotMaterial {
  readonly kind: BotDocumentKind;
  readonly fileName: "SOUL.md" | "MEMORY.md";
  readonly sourceName: string;
  readonly content: string;
}

export interface RejectedBotMaterial {
  readonly fileName: string;
  readonly reason: "unsupported_name" | "too_large" | "read_failed";
}

export interface PreparedBotMaterialImport {
  readonly accepted: readonly MatchedBotMaterial[];
  readonly rejected: readonly RejectedBotMaterial[];
}

function baseFileName(fileName: string): string {
  const slashIndex = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"));
  return slashIndex >= 0 ? fileName.slice(slashIndex + 1) : fileName;
}

function canonicalFileName(kind: BotDocumentKind): "SOUL.md" | "MEMORY.md" {
  return kind === "soul" ? "SOUL.md" : "MEMORY.md";
}

/**
 * Match a local file name to a Bot material kind (`SOUL.md` -> `soul`, `MEMORY.md` -> `memory`).
 * Rejects `AGENTS.md` and every other filename; `AGENTS.md` belongs to repositories, not Bot Materials.
 */
export function classifyBotMaterialFileName(fileName: string): BotDocumentKind | null {
  const upper = baseFileName(fileName).toUpperCase();
  if (upper === "SOUL.MD") return "soul";
  if (upper === "MEMORY.MD") return "memory";
  return null;
}

/**
 * Validate and read a batch of selected files for Bot Materials import.
 * Deduplicates by document kind (keeping the last selected file per kind).
 */
export async function prepareBotMaterialImports(
  files: readonly BotMaterialFileInput[],
): Promise<PreparedBotMaterialImport> {
  const acceptedByKind = new Map<BotDocumentKind, MatchedBotMaterial>();
  const rejected: RejectedBotMaterial[] = [];

  for (const file of files) {
    const sourceName = baseFileName(file.name);
    const kind = classifyBotMaterialFileName(sourceName);
    if (!kind) {
      rejected.push({ fileName: sourceName || file.name, reason: "unsupported_name" });
      continue;
    }

    let content: string;
    try {
      content = await file.text();
    } catch {
      // Surface unreadable files cleanly to the caller instead of aborting the rest of the batch.
      rejected.push({ fileName: sourceName, reason: "read_failed" });
      continue;
    }

    if (content.length > MAX_BOT_DOCUMENT_CHARS) {
      rejected.push({ fileName: sourceName, reason: "too_large" });
      continue;
    }

    acceptedByKind.set(kind, {
      kind,
      fileName: canonicalFileName(kind),
      sourceName,
      content,
    });
  }

  return {
    accepted: Array.from(acceptedByKind.values()),
    rejected,
  };
}

export function formatBotMaterialImportSuccess(importedCount: number): string {
  return `Imported ${importedCount} ${importedCount === 1 ? "file" : "files"}`;
}

export function formatBotMaterialImportRejection(
  rejected: readonly RejectedBotMaterial[],
): string | null {
  if (rejected.length === 0) return null;

  const unsupported = rejected
    .filter((item) => item.reason === "unsupported_name")
    .map((item) => item.fileName);
  const tooLarge = rejected
    .filter((item) => item.reason === "too_large")
    .map((item) => item.fileName);
  const readFailed = rejected
    .filter((item) => item.reason === "read_failed")
    .map((item) => item.fileName);

  const parts: string[] = [];
  if (unsupported.length > 0) {
    parts.push(`Rejected ${unsupported.join(", ")}. Only SOUL.md and MEMORY.md can be imported.`);
  }
  if (tooLarge.length > 0) {
    const verb = tooLarge.length === 1 ? "exceeds" : "exceed";
    parts.push(`${tooLarge.join(", ")} ${verb} the 256,000-character limit.`);
  }
  if (readFailed.length > 0) {
    parts.push(`Could not read ${readFailed.join(", ")}.`);
  }
  return parts.join(" ");
}
