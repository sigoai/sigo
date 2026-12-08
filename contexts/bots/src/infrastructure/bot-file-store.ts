import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { BOT_ID_PATTERN, type BotDocumentKind } from "../contract.ts";

const DOCUMENT_FILES: Readonly<Record<BotDocumentKind, "SOUL.md" | "MEMORY.md">> = {
  soul: "SOUL.md",
  memory: "MEMORY.md",
};

/**
 * On-disk storage for per-Bot `SOUL.md` and `MEMORY.md` under `$SIGO_STATE_DIR/bots/<botId>/`.
 * Uses private directory (`0700`) and file (`0600`) permissions with atomic temp-file renames.
 */
export interface BotFileStore {
  botDirectory(botId: string): string;
  documentPath(botId: string, kind: BotDocumentKind): string;
  readDocument(botId: string, kind: BotDocumentKind): string | undefined;
  writeDocument(botId: string, kind: BotDocumentKind, content: string): void;
  appendMemoryEntry(
    botId: string,
    entry: string,
  ): { readonly content: string; readonly addedLine: string };
  deleteBotFiles(botId: string): void;
}

function assertValidBotId(botId: string): void {
  if (!BOT_ID_PATTERN.test(botId)) {
    throw new Error(`Invalid bot identifier: "${botId}"`);
  }
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Ignore permission adjustments on filesystems that do not support POSIX chmod.
  }
}

function writeAtomicPrivateFile(filePath: string, content: string): void {
  const tempPath = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tempPath, filePath);
}

/** Create a file store rooted at `$SIGO_STATE_DIR/bots`. */
export function createBotFileStore(botsRootDir: string): BotFileStore {
  ensurePrivateDir(botsRootDir);

  function botDirectory(botId: string): string {
    assertValidBotId(botId);
    return join(botsRootDir, botId);
  }

  function documentPath(botId: string, kind: BotDocumentKind): string {
    return join(botDirectory(botId), DOCUMENT_FILES[kind]);
  }

  function readDocument(botId: string, kind: BotDocumentKind): string | undefined {
    const filePath = documentPath(botId, kind);
    if (!existsSync(filePath)) return undefined;
    return readFileSync(filePath, "utf8");
  }

  function writeDocument(botId: string, kind: BotDocumentKind, content: string): void {
    const dir = botDirectory(botId);
    ensurePrivateDir(dir);
    writeAtomicPrivateFile(documentPath(botId, kind), content);
  }

  function appendMemoryEntry(
    botId: string,
    entry: string,
  ): { readonly content: string; readonly addedLine: string } {
    const cleaned = entry.replace(/\r?\n/g, " ").trim();
    const addedLine = cleaned.startsWith("- ") ? cleaned : `- ${cleaned}`;
    const existing = readDocument(botId, "memory") ?? "# Memory\n";
    const lines = existing.split(/\r?\n/).filter((line) => line.trim() !== "No saved notes yet.");
    while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") {
      lines.pop();
    }
    if (lines.length === 0) {
      lines.push("# Memory");
    }
    if (lines.length === 1 && lines[0]?.startsWith("#")) {
      lines.push("");
    }
    lines.push(addedLine);
    const nextContent = `${lines.join("\n")}\n`;
    writeDocument(botId, "memory", nextContent);
    return { content: nextContent, addedLine };
  }

  function deleteBotFiles(botId: string): void {
    const dir = botDirectory(botId);
    rmSync(dir, { recursive: true, force: true });
  }

  return {
    botDirectory,
    documentPath,
    readDocument,
    writeDocument,
    appendMemoryEntry,
    deleteBotFiles,
  };
}
