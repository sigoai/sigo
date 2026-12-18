import { lstatSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { z } from "zod";

// Safe local-only OS file actions for Electron Desktop Host (ADR-0038, Decision 0081, SIGO-431):
// validates absolute paths before calling Electron `shell.openPath` or `shell.showItemInFolder`,
// returning stable error codes without leaking internal OS errors to the renderer.

const MAX_LOCAL_FILE_PATH_LENGTH = 4096;

const localFilePathSchema = z
  .string()
  .min(1)
  .max(MAX_LOCAL_FILE_PATH_LENGTH)
  .refine(
    (value) => {
      for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) return false;
      }
      return isAbsolute(value);
    },
    { message: "Must be a valid absolute file path without control characters." },
  );

export type LocalFileActionResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "invalid_path" | "not_found" | "not_file" | "not_directory" | "failed";
    };

export interface LocalFileShell {
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
}

function validateExistingPath(raw: unknown):
  | {
      readonly ok: true;
      readonly resolved: string;
      readonly isFile: boolean;
      readonly isDirectory: boolean;
    }
  | { readonly ok: false; readonly reason: "invalid_path" | "not_found" } {
  const parsed = localFilePathSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_path" };
  }
  const resolved = resolve(parsed.data);
  try {
    const stat = lstatSync(resolved);
    // A symlinked folder still counts as a folder; a dangling link does not.
    const target = stat.isSymbolicLink() ? statSync(resolved, { throwIfNoEntry: false }) : stat;
    return {
      ok: true,
      resolved,
      isFile: stat.isFile() || stat.isSymbolicLink(),
      isDirectory: target?.isDirectory() === true,
    };
  } catch {
    // Missing or inaccessible local path: return stable not_found code without leaking errno details.
    return { ok: false, reason: "not_found" };
  }
}

export async function openLocalFileInEditor(
  raw: unknown,
  shell: LocalFileShell,
): Promise<LocalFileActionResult> {
  const checked = validateExistingPath(raw);
  if (!checked.ok) return checked;
  if (!checked.isFile) {
    return { ok: false, reason: "not_file" };
  }
  try {
    const errorMessage = await shell.openPath(checked.resolved);
    return errorMessage === "" ? { ok: true } : { ok: false, reason: "failed" };
  } catch {
    // Electron shell.openPath rejected unexpectedly: surface stable failed code.
    return { ok: false, reason: "failed" };
  }
}

export function revealLocalFileInFolder(
  raw: unknown,
  shell: LocalFileShell,
): LocalFileActionResult {
  const checked = validateExistingPath(raw);
  if (!checked.ok) return checked;
  try {
    shell.showItemInFolder(checked.resolved);
    return { ok: true };
  } catch {
    // Electron shell.showItemInFolder threw unexpectedly: surface stable failed code.
    return { ok: false, reason: "failed" };
  }
}

/** Opens a local folder itself (showing its contents) in Finder, File Explorer, or the Linux file manager. */
export async function openLocalFolder(
  raw: unknown,
  shell: LocalFileShell,
): Promise<LocalFileActionResult> {
  const checked = validateExistingPath(raw);
  if (!checked.ok) return checked;
  if (!checked.isDirectory) {
    return { ok: false, reason: "not_directory" };
  }
  try {
    const errorMessage = await shell.openPath(checked.resolved);
    return errorMessage === "" ? { ok: true } : { ok: false, reason: "failed" };
  } catch {
    // Electron shell.openPath rejected unexpectedly: surface stable failed code.
    return { ok: false, reason: "failed" };
  }
}
