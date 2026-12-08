import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { attr, hashSource } from "./board-source.ts";
import { DESIGN_DIR } from "./boards.ts";
import type { DesignCheck } from "./check.ts";
import { readJsonFile } from "./json-file.ts";

/**
 * The token stylesheets in the canvas are uploaded blobs, and their contents are not visible in the repo. This hand-maintained record
 * holds, for each stylesheet, the content hash and blob address from its last upload. If the generated stylesheet changed and the record did not follow,
 * the canvas still has the old version.
 * For the upload steps, see the "Publish to the canvas" section of the design-board skill.
 */
export const CANVAS_STYLESHEETS_PATH = `${DESIGN_DIR}/canvas-stylesheets.json`;

const BLOB = /^\/_blob\/[0-9a-f]+$/;

const recordSchema = z.strictObject({
  $comment: z.string().optional(),
  sheets: z.array(
    z.strictObject({
      /** Repo-relative path. */
      path: z.string().min(1),
      /** Hash of the file content at upload time. */
      uploaded: z.string().regex(/^sha256:[0-9a-f]{16}$/, { error: "use sha256:<16 hex digits>" }),
      /** Address the board's `<link>` references after upload. */
      blob: z.string().regex(BLOB, { error: "use /_blob/<hex>" }),
    }),
  ),
});

type SheetsRead =
  | { ok: true; sheets: z.infer<typeof recordSchema>["sheets"] }
  | { ok: false; problems: string[] };

function readRecord(root: string): SheetsRead {
  const read = readJsonFile(root, CANVAS_STYLESHEETS_PATH, recordSchema);
  if (read.status === "missing")
    return { ok: false, problems: [`Missing ${CANVAS_STYLESHEETS_PATH}`] };
  if (read.status === "invalid") return { ok: false, problems: read.problems };
  return { ok: true, sheets: read.data.sheets };
}

/** When rendering boards, swap `/_blob/…` back to the stylesheet in the repo; throws when the record cannot be read. */
export function readCanvasStylesheets(root: string): { path: string; blob: string }[] {
  const read = readRecord(root);
  if (!read.ok) throw new Error(read.problems.join("\n"));
  return read.sheets;
}

/** The record is readable and every recorded stylesheet exists. This can be fixed offline, so it is an error. */
export const canvasStylesheetsRecorded: DesignCheck = {
  name: "canvas-stylesheets-record",
  run: ({ root }) => {
    const read = readRecord(root);
    if (!read.ok) return read.problems;
    return read.sheets
      .filter((sheet) => !existsSync(join(root, sheet.path)))
      .map(
        (sheet) =>
          `${CANVAS_STYLESHEETS_PATH} records stylesheet ${sheet.path}, which does not exist`,
      );
  },
};

/**
 * A generated stylesheet that differs from the last upload, or a board referencing a blob that is not the current address, both require
 * re-uploading in the canvas to fix. That cannot be done offline, so like screenshots they only report a warning (pending).
 */
export const canvasStylesheetsCurrent: DesignCheck = {
  name: "canvas-stylesheets",
  level: "warning",
  run: ({ root, boards, boardSource }) => {
    const read = readRecord(root);
    if (!read.ok) return [];
    const problems: string[] = [];
    for (const sheet of read.sheets) {
      const file = join(root, sheet.path);
      if (!existsSync(file)) continue;
      const hash = hashSource(readFileSync(file, "utf8"));
      if (hash !== sheet.uploaded) {
        problems.push(
          `${sheet.path} differs from the version uploaded to the canvas (pending): current ${hash}, uploaded ${sheet.uploaded}; re-upload it in the canvas, replace the /_blob/ address in the board, then update ${CANVAS_STYLESHEETS_PATH}`,
        );
      }
    }
    const blobs = new Set(read.sheets.map((sheet) => sheet.blob));
    for (const board of boards) {
      const links = boardSource(board)
        .elements.filter((element) => element.tagName === "link")
        .map((element) => attr(element, "href") ?? "")
        .filter((href) => BLOB.test(href));
      for (const href of new Set(links)) {
        if (!blobs.has(href)) {
          problems.push(
            `${board.file} references ${href}, which is not the current address of any stylesheet in the record (pending): replace it with the blob from ${CANVAS_STYLESHEETS_PATH}`,
          );
        }
      }
    }
    return problems;
  },
};
