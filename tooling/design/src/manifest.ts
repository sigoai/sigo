import { z } from "zod";

import { DESIGN_DIR } from "./boards.ts";
import { readJsonFile } from "./json-file.ts";

export const MANIFEST_PATH = `${DESIGN_DIR}/manifest.json`;

export const PLATFORMS = ["desktop", "web", "ios", "ipad", "android"] as const;
export const STATUSES = ["implemented", "partial", "not-started"] as const;

/** An attribute in state may list several values separated by `|` (e.g. `"true|false"`), meaning the record holds for all of them. */
export const STATE_ALTERNATIVE = "|";

const ticketSchema = z
  .string()
  .regex(/^SIGO-\d+$/, { error: "the ticket must be written as SIGO-<n>" });

/**
 * Explicit exception: a board state the implementation deliberately does not match. `state` names the board state it
 * covers (attributes and values of the board, inside the record's own state; `a|b` lists several values); `design:check`
 * rejects exceptions without a reason or with a state that does not exist. Covered states are reported as exceptions by
 * `pnpm design:conformance` instead of being compared. `ticket` points at the follow-up, when there is one.
 */
const exceptionSchema = z.strictObject({
  state: z.record(z.string(), z.string().min(1), {
    error: "an exception must name the board state it covers",
  }),
  what: z.string().trim().min(1, {
    error: "an exception must have what (how the implementation differs from the board)",
  }),
  reason: z
    .string({
      error: "an exception must give its reason (why the implementation cannot match the board)",
    })
    .trim()
    .min(1, {
      error: "an exception must give its reason (why the implementation cannot match the board)",
    }),
  ticket: ticketSchema.optional(),
});

/**
 * Legacy deviation: a hand-written note migrated from the pre-conformance `deviations` field (SIGO-575). It is an
 * informational initial value only: it never keeps a state out of `pnpm design:conformance` (only `exceptions` do). Once the
 * record has its first conformance result, `pnpm design:generate` drops its legacy deviations and `design:check` rejects any
 * left behind; a gap the implementation genuinely cannot close must be re-registered as an exception.
 */
const legacyDeviationSchema = z.strictObject({
  what: z.string().trim().min(1),
  reason: z.string().trim().min(1),
  ticket: ticketSchema.optional(),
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

/** Per-record conformance settings (`pnpm design:conformance`): `threshold` overrides the global default for the record's states. */
const entryConformanceSchema = z.strictObject({
  threshold: thresholdSchema.optional(),
});

export const boardEntrySchema = z.strictObject({
  board: z.string().min(1),
  state: z.record(z.string(), z.string().min(1)),
  platform: z.enum(PLATFORMS),
  target: targetSchema,
  fixture: z.string().min(1).optional(),
  /**
   * Implementation status. Computed from the recorded conformance results once the record has any (`pnpm design:generate`
   * writes it); until then the hand-maintained value stays as the initial value.
   */
  status: z.enum(STATUSES),
  exceptions: z.array(exceptionSchema).optional(),
  legacyDeviations: z.array(legacyDeviationSchema).optional(),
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
export type BoardException = NonNullable<BoardEntry["exceptions"]>[number];
export type LegacyDeviation = NonNullable<BoardEntry["legacyDeviations"]>[number];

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
