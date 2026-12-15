import {
  directoryFreshnessSchema,
  localCoreStatusSchema,
  projectedTerminalScratchSchema,
  type DirectoryFreshness,
  type LocalCoreStatus,
  type ProjectedTerminalScratch,
} from "@sigo/environment/contract";
import { z } from "zod";

import { controlHolderSchema } from "./control-holder.ts";
import { terminalUploadNameSchema } from "./file-upload-contract.ts";
import { MAX_TERMINAL_IMAGE_BYTES } from "./image-paste-contract.ts";
import { terminalProgramSchema } from "./programs.ts";
import { referencePart, terminalReferenceSchema, type TerminalReference } from "./reference.ts";

export type { DirectoryFreshness, LocalCoreStatus };
export { CHAT_BRIDGE_LABEL, CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL } from "@sigo/environment/contract";
export { terminalProgramSchema, type TerminalProgram } from "./programs.ts";
export {
  projectedTerminalScratchSchema as terminalScratchSchema,
  type ProjectedTerminalScratch as TerminalScratch,
};
export { shownTitle, tabLabel, type TabLabelTerminal } from "./tab-label.ts";

export { formatTerminalId, sameTerminalReference } from "./reference.ts";
export { terminalReferenceSchema, type TerminalReference };
export * from "./control-holder.ts";
export * from "./inbox.ts";
export * from "./operation-approval.ts";
export * from "./handoff.ts";
export * from "./quick-reply.ts";
export * from "./inbox-arrangement.ts";
export * from "./records/format.ts";
export * from "./records/reader.ts";
export * from "./records/writer.ts";
export * from "./record-port.ts";

/** Local-owner staging for a native Desktop screenshot. The path only ever goes to the pending terminal action. */
export const TERMINAL_SCREENSHOT_STAGE_PATH = "/api/terminal/stage-screenshot";
const MAX_SCREENSHOT_BASE64_BYTES = 4 * Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3);
export const MAX_SCREENSHOT_STAGE_BODY_BYTES: number = MAX_SCREENSHOT_BASE64_BYTES + 4096;
export const terminalScreenshotStageSchema: z.ZodObject<{
  target: typeof terminalReferenceSchema;
  name: z.ZodString;
  base64: z.ZodBase64;
}> = z.object({
  target: terminalReferenceSchema.refine(({ address }) => !address.includes("/")),
  name: terminalUploadNameSchema,
  base64: z.base64().max(MAX_SCREENSHOT_BASE64_BYTES),
});
export const terminalScreenshotStageReplySchema: z.ZodObject<{ path: z.ZodString }> = z.object({
  path: z.string().min(1),
});

export const MAX_TERMINAL_INPUT_BYTES = 2304;

export const FINISHED_TERMINAL_SCREEN_PATH = "/api/terminal/snapshot";
export const finishedTerminalScreenSchema: z.ZodObject<{ text: z.ZodString }> = z.object({
  text: z.string(),
});

/** Batch read-only screen text previews for Space detail / pane map thumbnails (decision 0061). */
export const TERMINAL_PREVIEWS_PATH = "/api/terminal/previews";
export const MAX_TERMINAL_PREVIEW_BATCH = 16;
export const MAX_TERMINAL_PREVIEW_CHARS = 4096;
export const terminalPreviewsRequestSchema: z.ZodObject<{
  references: z.ZodArray<typeof terminalReferenceSchema>;
  lines: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  references: z.array(terminalReferenceSchema).min(1).max(MAX_TERMINAL_PREVIEW_BATCH),
  lines: z.number().int().min(1).max(40).optional(),
});
export type TerminalPreviewsRequest = z.infer<typeof terminalPreviewsRequestSchema>;
export const terminalPreviewsResponseSchema: z.ZodObject<{
  previews: z.ZodRecord<z.ZodString, z.ZodString>;
}> = z.object({
  previews: z.record(z.string(), z.string()),
});
export type TerminalPreviewsResponse = z.infer<typeof terminalPreviewsResponseSchema>;

/** Stable lookup key for a terminal preview within an environment (`<coreId>:<address>`). */
export function terminalPreviewKey(coreId: string, address: string): string {
  return `${coreId}:${address}`;
}

export const SCRATCH_SUMMON_PATH = "/api/scratch/summon";
export const SCRATCH_REMOVE_PATH = "/api/scratch/remove";

export const scratchReferenceRequestSchema: z.ZodObject<{
  reference: typeof terminalReferenceSchema;
}> = z.object({
  reference: terminalReferenceSchema,
});
export type ScratchReferenceRequest = z.infer<typeof scratchReferenceRequestSchema>;

export const scratchRemoveReceiptSchema: z.ZodObject<{
  removed: z.ZodLiteral<true>;
}> = z.object({
  removed: z.literal(true),
});
export type ScratchRemoveReceipt = z.infer<typeof scratchRemoveReceiptSchema>;

export const scratchSummonTargetSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      kind: z.ZodLiteral<"terminal">;
      reference: typeof terminalReferenceSchema;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"file">;
      environmentId: typeof referencePart;
      coreId: typeof referencePart;
      path: z.ZodString;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"space">;
      environmentId: typeof referencePart;
      coreId: typeof referencePart;
      spaceId: typeof referencePart;
    }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("terminal"),
    reference: terminalReferenceSchema,
  }),
  z.object({
    kind: z.literal("file"),
    environmentId: referencePart,
    coreId: referencePart,
    path: z.string().min(1).max(4096),
  }),
  z.object({
    kind: z.literal("space"),
    environmentId: referencePart,
    coreId: referencePart,
    spaceId: referencePart,
  }),
]);
export type ScratchSummonTarget = z.infer<typeof scratchSummonTargetSchema>;

export const scratchSummonRequestSchema: z.ZodUnion<
  [
    z.ZodObject<{
      target: typeof scratchSummonTargetSchema;
    }>,
    z.ZodObject<{
      reference: typeof terminalReferenceSchema;
    }>,
  ]
> = z.union([
  z.object({ target: scratchSummonTargetSchema }),
  z.object({ reference: terminalReferenceSchema }),
]);
export type ScratchSummonRequest = z.infer<typeof scratchSummonRequestSchema>;

export const scratchSummonReceiptSchema: z.ZodObject<{
  reference: typeof terminalReferenceSchema;
  root: z.ZodString;
  name: z.ZodString;
}> = z.object({
  reference: terminalReferenceSchema,
  root: z.string().min(1).max(4096),
  name: z.string().min(1).max(256),
});
export type ScratchSummonReceipt = z.infer<typeof scratchSummonReceiptSchema>;

export const terminalSchema: z.ZodObject<{
  address: z.ZodString;
  name: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  title: z.ZodDefault<z.ZodString>;
  state: z.ZodEnum<{
    live: "live";
    finished: "finished";
  }>;
  cwd: z.ZodOptional<z.ZodString>;
  exitCode: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  finishedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  program: z.ZodOptional<typeof terminalProgramSchema>;
  chatHook: z.ZodOptional<z.ZodLiteral<true>>;
  scratch: z.ZodOptional<typeof projectedTerminalScratchSchema>;
}> = z.object({
  address: referencePart,
  name: z.string().nullable().default(null),
  title: z.string().default(""),
  state: z.enum(["live", "finished"]),
  /** Current working directory of the foreground process; pane subtitles use this to locate the worktree. Undefined when omitted by older core versions. */
  cwd: z.string().max(4096).optional(),
  /**
   * Exit code of a finished terminal (preserved after `core run` ends); null when killed by a signal. Omitted for live terminals and older environments.
   * Panes render this as "Process exited · code N".
   */
  exitCode: z.number().int().nullable().optional(),
  /** Timestamp (ms) when the terminal finished; omitted if unknown. */
  finishedAt: z.number().int().nonnegative().nullable().optional(),
  /**
   * Program running inside the terminal (identified by Host daemon from herdr-app's program table): used for display when the tab is unnamed. Omitted by older Host daemon versions.
   */
  program: terminalProgramSchema.optional(),
  /** Sigo launched this Codex with its Chat hook, so Chat can follow it; a Codex typed into a terminal cannot be. */
  chatHook: z.literal(true).optional(),
  /**
   * Readonly Scratch metadata derived from the `sigo.scratch` label (Decision 0113); omitted for regular terminals so raw labels stay server-side.
   */
  scratch: projectedTerminalScratchSchema.optional(),
});

/**
 * An `hc machine` target (SIGO-200): the remote core's permanent identity, the local core's alias for it, and connection state.
 * Not present for the local core.
 */
export const coreMachineSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  state: z.ZodString;
  rawState: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  since: z.ZodNullable<z.ZodNumber>;
  why: z.ZodNullable<z.ZodString>;
  host: z.ZodNullable<z.ZodString>;
  version: z.ZodNullable<z.ZodString>;
  generation: z.ZodOptional<z.ZodNumber>;
  lastSyncedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  expectedId: z.ZodOptional<z.ZodString>;
  actualId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: referencePart,
  name: z.string().min(1).max(256),
  state: z.string().min(1).max(32),
  rawState: z.string().min(1).max(32).nullable().optional(),
  since: z.number().int().nonnegative().nullable(),
  why: z.string().max(4096).nullable(),
  host: z.string().max(256).nullable(),
  version: z.string().max(64).nullable(),
  generation: z.number().int().nonnegative().optional(),
  lastSyncedAt: z.number().int().nonnegative().nullable().optional(),
  expectedId: referencePart.optional(),
  actualId: referencePart.optional(),
});
export type TerminalMachine = z.infer<typeof coreMachineSchema>;

export const coreDirectorySchema: z.ZodObject<{
  coreId: z.ZodString;
  name: z.ZodDefault<z.ZodString>;
  machine: z.ZodOptional<typeof coreMachineSchema>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
  terminals: z.ZodArray<typeof terminalSchema>;
}> = z.object({
  coreId: referencePart,
  /** Display name for the core (socket filename or machine name); disambiguates Spaces with the same name on one computer; coreId is never shown in UI. */
  name: z.string().max(256).default(""),
  /** Remote `hc machine` target; omitted for the local core. */
  machine: coreMachineSchema.optional(),
  /** Freshness of this target's directory; `stale` when a single directory read times out while the core session remains alive. */
  freshness: directoryFreshnessSchema.optional(),
  terminals: z.array(terminalSchema),
});

export const terminalDirectorySchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodDefault<z.ZodString>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
  coreStatus: z.ZodOptional<typeof localCoreStatusSchema>;
  cores: z.ZodArray<typeof coreDirectorySchema>;
}> = z.object({
  environmentId: referencePart,
  /** Computer name (the environment's hostname, from the same source as account linking), shown in the sidebar Spaces section header. */
  name: z.string().max(64).default(""),
  /** Overall freshness of this environment's directory projection; `stale` or `syncing` whenever any local core is pending sync. */
  freshness: directoryFreshnessSchema.optional(),
  /** Shared local core control session status; helps the workbench distinguish pending directory sync from a truly disconnected core. */
  coreStatus: localCoreStatusSchema.optional(),
  cores: z.array(coreDirectorySchema),
});

export type TerminalDirectory = z.infer<typeof terminalDirectorySchema>;

/** Response from `/api/terminal/rerun`: address of the newly started terminal (same core); the pane in the layout already points to it. */
export const terminalRerunReceiptSchema: z.ZodObject<{ address: z.ZodString }> = z.object({
  address: referencePart,
});
export type TerminalRerunReceipt = z.infer<typeof terminalRerunReceiptSchema>;

const gridSchema: z.ZodObject<{
  cols: z.ZodNumber;
  rows: z.ZodNumber;
}> = z.object({
  cols: z.number().int().min(1).max(65535),
  rows: z.number().int().min(1).max(65535),
});

const controlVersionSchema: z.ZodObject<{
  streamId: z.ZodUUID;
  generation: z.ZodUUID;
}> = z.object({
  streamId: z.uuid(),
  generation: z.uuid(),
});
export type ControlVersion = z.infer<typeof controlVersionSchema>;
export type TerminalGrid = z.infer<typeof gridSchema>;

export const controlReceiptSchema: z.ZodObject<{
  generation: z.ZodUUID;
  receipt: z.ZodUUID;
}> = z.object({
  generation: z.uuid(),
  receipt: z.uuid(),
});
export type ControlReceipt = z.infer<typeof controlReceiptSchema>;

/** Maximum number of viewers listed per terminal in presence projections. */
export const MAX_VIEWERS = 32;

export const terminalControlEventSchema: z.ZodObject<{
  streamId: z.ZodUUID;
  generation: z.ZodUUID;
  kind: z.ZodLiteral<"control">;
  owner: z.ZodEnum<{
    none: "none";
    self: "self";
    other: "other";
  }>;
  holder: z.ZodOptional<typeof controlHolderSchema>;
  viewers: z.ZodOptional<z.ZodArray<typeof controlHolderSchema>>;
  visibilityRevision: z.ZodOptional<z.ZodNumber>;
  imagePaste: z.ZodOptional<z.ZodLiteral<true>>;
}> = controlVersionSchema.extend({
  kind: z.literal("control"),
  owner: z.enum(["none", "self", "other"]),
  /** Present when owner is `other`, identifying the party holding control. */
  holder: controlHolderSchema.optional(),
  /**
   * Presence projection: other viewers currently observing this terminal (excluding the recipient). Sent only over trusted observe streams;
   * omitted when no one else is viewing.
   */
  viewers: z.array(controlHolderSchema).max(MAX_VIEWERS).optional(),
  visibilityRevision: z.int().positive().optional(),
  imagePaste: z.literal(true).optional(),
});
export type TerminalControlEvent = z.infer<typeof terminalControlEventSchema>;

export function terminalHref(reference: TerminalReference): string {
  const query = new URLSearchParams({
    environment: reference.environmentId,
    core: reference.coreId,
    terminal: reference.address,
  });
  return `/?${query.toString()}`;
}

export function readTerminalLink(search: string):
  | {
      readonly kind: "directory";
      readonly reference?: never;
    }
  | {
      readonly kind: "terminal";
      readonly reference: {
        environmentId: string;
        coreId: string;
        address: string;
      };
    }
  | {
      readonly kind: "invalid";
      readonly reference?: never;
    } {
  const query = new URLSearchParams(search);
  const environment = query.getAll("environment");
  const core = query.getAll("core");
  const terminal = query.getAll("terminal");
  if (!environment.length && !core.length && !terminal.length)
    return { kind: "directory" } as const;

  const parsed = terminalReferenceSchema.safeParse({
    environmentId: environment.length === 1 ? environment[0] : undefined,
    coreId: core.length === 1 ? core[0] : undefined,
    address: terminal.length === 1 ? terminal[0] : undefined,
  });
  return parsed.success
    ? ({ kind: "terminal", reference: parsed.data } as const)
    : ({ kind: "invalid" } as const);
}

export * from "./image-paste-contract.ts";

export * from "./file-upload-contract.ts";
export {
  OPEN_TERMINAL_COMMAND,
  OPEN_TERMINAL_RIGHT_PANE_COMMAND,
  terminalPaletteItems,
  type TerminalPaletteSnapshot,
} from "./palette-items.ts";

export {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  cachedInboxSnapshotSchema,
  offlineInboxValue,
  type OfflineInboxSnapshot,
} from "./offline-inbox.ts";
