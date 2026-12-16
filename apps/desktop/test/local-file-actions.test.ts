import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  openLocalFileInEditor,
  openLocalFolder,
  revealLocalFileInFolder,
  type LocalFileShell,
} from "../src/local-file-actions.ts";

describe("local desktop file actions (SIGO-431)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempWorkspace(): { dir: string; file: string; subDir: string } {
    const dir = mkdtempSync(join(tmpdir(), "sigo-local-file-actions-"));
    dirs.push(dir);
    const subDir = join(dir, "nested");
    mkdirSync(subDir, { recursive: true });
    const file = join(subDir, "example.ts");
    writeFileSync(file, "export const answer = 42;\n");
    return { dir, file, subDir };
  }

  test("rejects relative paths, NUL bytes, control characters, and missing files", async () => {
    const shell: LocalFileShell = {
      openPath: vi.fn(async () => ""),
      showItemInFolder: vi.fn(),
    };
    const { dir } = makeTempWorkspace();

    await expect(openLocalFileInEditor("relative/path.ts", shell)).resolves.toEqual({
      ok: false,
      reason: "invalid_path",
    });
    await expect(openLocalFileInEditor(`${dir}/a\0b.ts`, shell)).resolves.toEqual({
      ok: false,
      reason: "invalid_path",
    });
    await expect(openLocalFileInEditor(`${dir}/a\nb.ts`, shell)).resolves.toEqual({
      ok: false,
      reason: "invalid_path",
    });
    await expect(openLocalFileInEditor(join(dir, "does-not-exist.ts"), shell)).resolves.toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(revealLocalFileInFolder("relative/dir", shell)).toEqual({
      ok: false,
      reason: "invalid_path",
    });
    expect(revealLocalFileInFolder(join(dir, "missing"), shell)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  test("openLocalFileInEditor opens existing files only and rejects directories", async () => {
    const openPath = vi.fn(async () => "");
    const shell: LocalFileShell = { openPath, showItemInFolder: vi.fn() };
    const { file, subDir } = makeTempWorkspace();

    await expect(openLocalFileInEditor(subDir, shell)).resolves.toEqual({
      ok: false,
      reason: "not_file",
    });
    expect(openPath).not.toHaveBeenCalled();

    await expect(openLocalFileInEditor(file, shell)).resolves.toEqual({ ok: true });
    expect(openPath).toHaveBeenCalledWith(resolve(file));
  });

  test("openLocalFileInEditor maps shell errors to stable failed code", async () => {
    const shell: LocalFileShell = {
      openPath: vi.fn(async () => "No application registered"),
      showItemInFolder: vi.fn(),
    };
    const { file } = makeTempWorkspace();

    await expect(openLocalFileInEditor(file, shell)).resolves.toEqual({
      ok: false,
      reason: "failed",
    });
  });

  test("revealLocalFileInFolder reveals both existing files and directories", () => {
    const showItemInFolder = vi.fn();
    const shell: LocalFileShell = { openPath: vi.fn(async () => ""), showItemInFolder };
    const { file, subDir } = makeTempWorkspace();

    expect(revealLocalFileInFolder(file, shell)).toEqual({ ok: true });
    expect(revealLocalFileInFolder(subDir, shell)).toEqual({ ok: true });
    expect(showItemInFolder).toHaveBeenNthCalledWith(1, resolve(file));
    expect(showItemInFolder).toHaveBeenNthCalledWith(2, resolve(subDir));
  });

  test("openLocalFolder opens existing directories, including symlinked ones", async () => {
    const openPath = vi.fn(async () => "");
    const shell: LocalFileShell = { openPath, showItemInFolder: vi.fn() };
    const { dir, subDir } = makeTempWorkspace();
    // A junction is a directory symlink on Windows that needs no extra privilege; other platforms ignore the type.
    const linked = join(dir, "linked");
    symlinkSync(subDir, linked, "junction");

    await expect(openLocalFolder(subDir, shell)).resolves.toEqual({ ok: true });
    await expect(openLocalFolder(linked, shell)).resolves.toEqual({ ok: true });
    expect(openPath).toHaveBeenNthCalledWith(1, resolve(subDir));
    expect(openPath).toHaveBeenNthCalledWith(2, resolve(linked));
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  test("openLocalFolder refuses files, missing paths, and invalid paths", async () => {
    const openPath = vi.fn(async () => "");
    const shell: LocalFileShell = { openPath, showItemInFolder: vi.fn() };
    const { dir, file } = makeTempWorkspace();
    const dangling = join(dir, "dangling");
    symlinkSync(join(dir, "gone"), dangling, "junction");

    await expect(openLocalFolder(file, shell)).resolves.toEqual({
      ok: false,
      reason: "not_directory",
    });
    await expect(openLocalFolder(dangling, shell)).resolves.toEqual({
      ok: false,
      reason: "not_directory",
    });
    await expect(openLocalFolder(join(dir, "missing"), shell)).resolves.toEqual({
      ok: false,
      reason: "not_found",
    });
    await expect(openLocalFolder("relative/dir", shell)).resolves.toEqual({
      ok: false,
      reason: "invalid_path",
    });
    await expect(openLocalFolder(`${dir}/a\nb`, shell)).resolves.toEqual({
      ok: false,
      reason: "invalid_path",
    });
    await expect(openLocalFolder(42, shell)).resolves.toEqual({
      ok: false,
      reason: "invalid_path",
    });
    expect(openPath).not.toHaveBeenCalled();
  });

  test("openLocalFolder maps shell errors to stable failed code", async () => {
    const shell: LocalFileShell = {
      openPath: vi.fn(async () => "Failed to open folder"),
      showItemInFolder: vi.fn(),
    };
    const { subDir } = makeTempWorkspace();

    await expect(openLocalFolder(subDir, shell)).resolves.toEqual({ ok: false, reason: "failed" });
  });
});
