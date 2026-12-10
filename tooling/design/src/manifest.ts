import { z } from "zod";

import { DESIGN_DIR } from "./boards.ts";
import { readJsonFile } from "./json-file.ts";

export const MANIFEST_PATH = `${DESIGN_DIR}/manifest.json`;

export const PLATFORMS = ["desktop", "web", "ios", "ipad", "android"] as const;
export const STATUSES = ["implemented", "partial", "not-started"] as const;

/** An attribute in state may list several values separated by `|` (e.g. `"true|false"`), meaning the record holds for all of them. */
export const STATE_ALTERNATIVE = "|";

const ticketSchema = z
  .string({ error: "every deviation must carry a ticket" })
  .regex(/^SIGO-\d+$/, { error: "the ticket must be written as SIGO-<n>" });

const deviationSchema = z.strictObject({
  what: z
    .string()
    .trim()
    .min(1, { error: "a deviation must have what (how it differs from the board)" }),
  why: z.string().trim().min(1, { error: "a deviation must have why (why it was done this way)" }),
  ticket: ticketSchema,
});

const targetSchema = z.strictObject({
  route: z.string().min(1).optional(),
  component: z
    .string()
    .regex(/^[^#\s]+#[A-Za-z_$][\w$]*$/, {
      error: "component must be written as <repo-relative path>#<export name>",
    })
    .optional(),
});

/** Share of differing pixels (0-1) above which a conformance comparison is over threshold. */
const thresholdSchema = z.number().min(0).max(1);

/**
 * Per-record conformance settings (`pnpm design:conformance`): `threshold` overrides the global default for the record's
 * states; `exception` is the reason its states are not compared, reported as exceptions instead.
 */
const entryConformanceSchema = z.strictObject({
  threshold: thresholdSchema.optional(),
  exception: z
    .string()
    .trim()
    .min(1, { error: "a conformance exception must give its reason" })
    .optional(),
});

export const boardEntrySchema = z.strictObject({
  board: z.string().min(1),
  state: z.record(z.string(), z.string().min(1)),
  platform: z.enum(PLATFORMS),
  target: targetSchema,
  fixture: z.string().min(1).optional(),
  status: z.enum(STATUSES),
  deviations: z.array(deviationSchema),
  conformance: entryConformanceSchema.optional(),
});

export const manifestSchema = z.strictObject({
  $comment: z.string().optional(),
  /** Global conformance settings; `threshold` replaces the built-in default for every record without its own. */
  conformance: z.strictObject({ threshold: thresholdSchema.optional() }).optional(),
  entries: z.array(boardEntrySchema),
});

export type BoardEntry = z.infer<typeof boardEntrySchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export type Platform = BoardEntry["platform"];
export type Status = BoardEntry["status"];

export type ManifestRead = { ok: true; manifest: Manifest } | { ok: false; problems: string[] };

/** Reads the manifest and validates it with zod; errors carry the field path and a readable reason. */
export function readManifest(root: string): ManifestRead {
  const read = readJsonFile(root, MANIFEST_PATH, manifestSchema);
  if (read.status === "ok") return { ok: true, manifest: read.data };
  if (read.status === "missing") return { ok: false, problems: [`Missing ${MANIFEST_PATH}`] };
  return { ok: false, problems: read.problems };
}

export function stateValues(value: string): string[] {
  return value.split(STATE_ALTERNATIVE);
}
