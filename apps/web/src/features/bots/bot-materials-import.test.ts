import { MAX_BOT_DOCUMENT_CHARS } from "@sigo/bots/contract";
import { describe, expect, test } from "vitest";

import {
  classifyBotMaterialFileName,
  formatBotMaterialImportRejection,
  formatBotMaterialImportSuccess,
  prepareBotMaterialImports,
  type BotMaterialFileInput,
} from "./bot-materials-import.ts";

function fakeFile(name: string, content: string): BotMaterialFileInput {
  return {
    name,
    async text() {
      return content;
    },
  };
}

describe("bot-materials-import (SIGO-644)", () => {
  test("classifies SOUL.md and MEMORY.md case-insensitively and rejects AGENTS.md and other filenames", () => {
    expect(classifyBotMaterialFileName("SOUL.md")).toBe("soul");
    expect(classifyBotMaterialFileName("soul.md")).toBe("soul");
    expect(classifyBotMaterialFileName("Soul.MD")).toBe("soul");
    expect(classifyBotMaterialFileName("nested/path/SOUL.md")).toBe("soul");
    expect(classifyBotMaterialFileName("MEMORY.md")).toBe("memory");
    expect(classifyBotMaterialFileName("memory.md")).toBe("memory");
    expect(classifyBotMaterialFileName("C:\\bots\\MEMORY.MD")).toBe("memory");

    expect(classifyBotMaterialFileName("AGENTS.md")).toBeNull();
    expect(classifyBotMaterialFileName("agents.md")).toBeNull();
    expect(classifyBotMaterialFileName("repo/AGENTS.md")).toBeNull();
    expect(classifyBotMaterialFileName("README.md")).toBeNull();
    expect(classifyBotMaterialFileName("SOUL.txt")).toBeNull();
    expect(classifyBotMaterialFileName("my-soul.md")).toBeNull();
    expect(classifyBotMaterialFileName("")).toBeNull();
  });

  test("prepares one or two matched files and rejects AGENTS.md without falling back to SOUL.md", async () => {
    const result = await prepareBotMaterialImports([
      fakeFile("soul.md", "# Soul\nBe concise.\n"),
      fakeFile("AGENTS.md", "# Repo agents\n"),
      fakeFile("MEMORY.md", "# Memory\n- Prefer pnpm\n"),
      fakeFile("notes.md", "random"),
    ]);

    expect(result.accepted).toEqual([
      {
        kind: "soul",
        fileName: "SOUL.md",
        sourceName: "soul.md",
        content: "# Soul\nBe concise.\n",
      },
      {
        kind: "memory",
        fileName: "MEMORY.md",
        sourceName: "MEMORY.md",
        content: "# Memory\n- Prefer pnpm\n",
      },
    ]);
    expect(result.rejected).toEqual([
      { fileName: "AGENTS.md", reason: "unsupported_name" },
      { fileName: "notes.md", reason: "unsupported_name" },
    ]);
  });

  test("rejects oversized files and read failures, and keeps the last duplicate per kind", async () => {
    const unreadable: BotMaterialFileInput = {
      name: "MEMORY.md",
      async text() {
        throw new Error("disk error");
      },
    };
    const oversized = fakeFile("SOUL.md", "x".repeat(MAX_BOT_DOCUMENT_CHARS + 1));

    const failureResult = await prepareBotMaterialImports([oversized, unreadable]);
    expect(failureResult.accepted).toEqual([]);
    expect(failureResult.rejected).toEqual([
      { fileName: "SOUL.md", reason: "too_large" },
      { fileName: "MEMORY.md", reason: "read_failed" },
    ]);

    const dedupResult = await prepareBotMaterialImports([
      fakeFile("a/SOUL.md", "first"),
      fakeFile("b/soul.md", "second"),
    ]);
    expect(dedupResult.accepted).toEqual([
      {
        kind: "soul",
        fileName: "SOUL.md",
        sourceName: "soul.md",
        content: "second",
      },
    ]);
  });

  test("formats import success and rejection messages clearly", () => {
    expect(formatBotMaterialImportSuccess(1)).toBe("Imported 1 file");
    expect(formatBotMaterialImportSuccess(2)).toBe("Imported 2 files");

    expect(formatBotMaterialImportRejection([])).toBeNull();
    expect(
      formatBotMaterialImportRejection([{ fileName: "AGENTS.md", reason: "unsupported_name" }]),
    ).toBe("Rejected AGENTS.md. Only SOUL.md and MEMORY.md can be imported.");
    expect(
      formatBotMaterialImportRejection([
        { fileName: "AGENTS.md", reason: "unsupported_name" },
        { fileName: "README.md", reason: "unsupported_name" },
      ]),
    ).toBe("Rejected AGENTS.md, README.md. Only SOUL.md and MEMORY.md can be imported.");
    expect(formatBotMaterialImportRejection([{ fileName: "SOUL.md", reason: "too_large" }])).toBe(
      "SOUL.md exceeds the 256,000-character limit.",
    );
    expect(
      formatBotMaterialImportRejection([{ fileName: "MEMORY.md", reason: "read_failed" }]),
    ).toBe("Could not read MEMORY.md.");
  });
});
