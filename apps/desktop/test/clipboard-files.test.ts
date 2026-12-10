import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import { createTerminalClipboard } from "../src/clipboard-files.ts";
import { readClipboardFilePaths, readTerminalClipboard } from "../src/clipboard-image.ts";

vi.mock("electron", () => ({ clipboard: { read: async () => [] } }));
vi.mock(import("../src/clipboard-image.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  readClipboardFilePaths: vi.fn(),
  readTerminalClipboard: vi.fn(),
}));

test("reads a new clipboard selection while an obsolete selection still waits for native clipboard", async () => {
  const root = await mkdtemp("/tmp/sigo-clipboard-race-");
  const firstPath = join(root, "first.log");
  const nextPath = join(root, "next.log");
  const readPaths = vi.mocked(readClipboardFilePaths);
  const readClipboard = vi.mocked(readTerminalClipboard);
  const session = createTerminalClipboard();
  let release: (() => void) | undefined;
  try {
    await Promise.all([writeFile(firstPath, "first"), writeFile(nextPath, "next")]);
    readClipboard.mockResolvedValueOnce({ kind: "files", paths: [firstPath] });
    const first = await session.read("upload");
    if (first.kind !== "file-selection" || first.items[0]?.kind !== "file")
      throw new Error("Expected an initial file selection.");

    readPaths.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([firstPath]);
        }),
    );
    const obsolete = session.readFile(first.selectionId, first.items[0].id);
    readClipboard.mockResolvedValueOnce({ kind: "files", paths: [nextPath] });
    const next = await session.read("upload");
    if (next.kind !== "file-selection" || next.items[0]?.kind !== "file")
      throw new Error("Expected a replacement file selection.");

    readPaths.mockResolvedValueOnce([nextPath]);
    expect(await session.readFile(next.selectionId, next.items[0].id)).toEqual({
      kind: "bytes",
      bytes: new TextEncoder().encode("next"),
    });
    release?.();
    expect(await obsolete).toEqual({ kind: "unavailable" });
  } finally {
    release?.();
    readPaths.mockReset();
    readClipboard.mockReset();
    await rm(root, { recursive: true, force: true });
  }
});
