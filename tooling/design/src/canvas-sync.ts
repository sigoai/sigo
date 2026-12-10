import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { hashSource } from "./board-source.ts";
import { DESIGN_DIR } from "./boards.ts";
import { readJsonFile } from "./json-file.ts";

/**
 * Board files that are mirrored to the Sigo design boards canvas artifact (`project/<file>` in the artifact).
 * The repo is the source of truth; the canvas is a published copy. This record holds the content hash of each file
 * as it was when last published, and the artifact version that publish produced.
 */
export const CANVAS_SYNC_PATH = `${DESIGN_DIR}/canvas-sync.json`;

const recordSchema = z.strictObject({
  $comment: z.string().optional(),
  /** Address of the canvas artifact the boards are published to, kept next to the version it was published at. Omitted from the tracked record (ADR-0029: no private canvas URLs in the repo); `SIGO_DESIGN_CANVAS_URL` supplies it instead. */
  url: z.string().url().optional(),
  /** Artifact version id returned by the last publish, or null when nothing was recorded yet. */
  version: z.string().nullable(),
  /** Repo-relative file name under docs/design → content hash at publish time. */
  files: z.record(z.string(), z.string().regex(/^sha256:[0-9a-f]{16}$/)),
});

export type CanvasSyncRecord = z.infer<typeof recordSchema>;

/** Top-level files under docs/design that the canvas artifact carries (boards and canvas.json). Stylesheets are excluded: they go through canvas-stylesheets.json. */
export function syncedFiles(root: string): string[] {
  const dir = join(root, DESIGN_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".dc.html") || name === "canvas.json")
    .sort();
}

export function hashFiles(root: string, names: string[]): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => [name, hashSource(readFileSync(join(root, DESIGN_DIR, name)))]),
  );
}

export function readCanvasSyncRecord(root: string): CanvasSyncRecord {
  const read = readJsonFile(root, CANVAS_SYNC_PATH, recordSchema);
  if (read.status === "missing") return { version: null, files: {} };
  if (read.status === "invalid") throw new Error(read.problems.join("\n"));
  return read.data;
}

export type SyncPlan = {
  record: CanvasSyncRecord;
  /** Files whose content differs from the record, or that the record does not have yet. */
  changed: string[];
  /** Files the record has but the repo no longer does: remove them from the artifact. */
  removed: string[];
};

export function planCanvasSync(root: string): SyncPlan {
  const record = readCanvasSyncRecord(root);
  const names = syncedFiles(root);
  const current = hashFiles(root, names);
  const changed = names.filter((name) => record.files[name] !== current[name]);
  const removed = Object.keys(record.files).filter((name) => !(name in current));
  return { record, changed, removed };
}

/** Writes the record after a successful publish: hashes of every synced file now in the repo, plus the artifact version the publish returned. The canvas address is kept. */
export function recordCanvasSync(root: string, version: string): CanvasSyncRecord {
  const names = syncedFiles(root);
  const { url } = readCanvasSyncRecord(root);
  const next: CanvasSyncRecord = {
    $comment:
      "Written by `pnpm design:sync:record <version>` after publishing to the canvas artifact. `url` is the canvas artifact (hand-maintained configuration); hashes are of the files published, not of the artifact's live content.",
    ...(url === undefined ? {} : { url }),
    version,
    files: hashFiles(root, names),
  };
  writeFileSync(join(root, CANVAS_SYNC_PATH), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
