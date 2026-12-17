import { z } from "zod";

import { type LayoutNode, versionedLayoutSchema } from "./document.ts";
import { agentPresetSchema, type LayoutIntentSchema, layoutIntentSchema } from "./intents.ts";
import { id, version } from "./shared.ts";

// Layout HTTP and stream protocol: edit target, agent availability, watch subscription, edit receipt,
// and the NDJSON snapshot stream (ADR-0017).

export const layoutTargetSchema: z.ZodObject<{
  coreId: z.ZodString;
}> = z.object({ coreId: id });
export const AGENT_AVAILABILITY_PATH = "/api/layout/agent-availability";
/** Agents found on the computer or remote machine running `coreId`, by host runtime discovery (ADR-0057). */
export const agentAvailabilityTargetSchema: z.ZodObject<{
  coreId: z.ZodString;
}> = layoutTargetSchema;
const presetAvailabilitySchema: z.ZodEnum<{ available: "available"; missing: "missing" }> = z.enum([
  "available",
  "missing",
]);
export const agentAvailabilitySchema: z.ZodRecord<
  typeof agentPresetSchema,
  typeof presetAvailabilitySchema
> = z.record(agentPresetSchema, presetAvailabilitySchema);
export type AgentAvailability = z.infer<typeof agentAvailabilitySchema>;

/** `/api/layout/watch` subscription target: supports a single core (`coreId`) or multiplexing multiple cores (`coreIds`). */
export const layoutWatchTargetSchema: z.ZodUnion<
  readonly [z.ZodObject<{ coreId: z.ZodString }>, z.ZodObject<{ coreIds: z.ZodArray<z.ZodString> }>]
> = z.union([layoutTargetSchema, z.object({ coreIds: z.array(id).min(1).max(64) })]);
export const layoutEditSchema: z.ZodObject<{
  coreId: z.ZodString;
  version: z.ZodNumber;
  intent: LayoutIntentSchema;
}> = layoutTargetSchema.extend({
  version,
  intent: layoutIntentSchema,
});
export type LayoutEdit = z.infer<typeof layoutEditSchema>;

/** An older Host daemon does not recognize the requested layout intent. */
export const unsupportedLayoutIntentErrorSchema: z.ZodObject<{
  error: z.ZodLiteral<"unsupported_intent">;
}> = z.object({
  error: z.literal("unsupported_intent"),
});

const layoutReleaseFailureSchema: z.ZodObject<{
  address: z.ZodString;
  operation: z.ZodEnum<{ label: "label"; end: "end" }>;
  reason: z.ZodEnum<{ unconfirmed: "unconfirmed"; still_in_layout: "still_in_layout" }>;
}> = z.object({
  address: z.string(),
  operation: z.enum(["label", "end"]),
  reason: z.enum(["unconfirmed", "still_in_layout"]),
});
export type LayoutReleaseFailure = z.infer<typeof layoutReleaseFailureSchema>;

/** Where a `restore-closed` intent put the closed Pane or Tab. */
const layoutRestoredSchema: z.ZodObject<{
  spaceId: z.ZodString;
  tabId: z.ZodString;
  paneId: z.ZodString;
  moved: z.ZodBoolean;
  alreadyOpen: z.ZodBoolean;
  exited: z.ZodNumber;
}> = z.object({
  spaceId: id,
  tabId: id,
  paneId: id,
  /** The original position was gone, so the Pane went into a new Tab. */
  moved: z.boolean(),
  /** Nothing was written: the content is already shown at this position. */
  alreadyOpen: z.boolean(),
  /** Terminals left out because they had exited. */
  exited: z.number().int().nonnegative(),
});
export type LayoutRestored = z.infer<typeof layoutRestoredSchema>;

export const layoutReceiptSchema: z.ZodObject<{
  snapshot: z.ZodObject<{
    version: z.ZodNumber;
    value: z.ZodNullable<
      z.ZodCustom<
        {
          [x: string]: unknown;
          spaces: {
            [x: string]: unknown;
            id: string;
            tabs: {
              [x: string]: unknown;
              id: string;
              root: LayoutNode;
              name?: string | null | undefined;
            }[];
            name?: string | null | undefined;
          }[];
        },
        {
          [x: string]: unknown;
          spaces: {
            [x: string]: unknown;
            id: string;
            tabs: {
              [x: string]: unknown;
              id: string;
              root: LayoutNode;
              name?: string | null | undefined;
            }[];
            name?: string | null | undefined;
          }[];
        }
      >
    >;
  }>;
  obsolete: z.ZodBoolean;
  createdTabId: z.ZodOptional<z.ZodString>;
  createdPaneId: z.ZodOptional<z.ZodString>;
  focusedPaneId: z.ZodOptional<z.ZodString>;
  releaseFailures: z.ZodOptional<z.ZodArray<typeof layoutReleaseFailureSchema>>;
  restored: z.ZodOptional<typeof layoutRestoredSchema>;
  needsConfirmation: z.ZodOptional<z.ZodLiteral<true>>;
}> = z.object({
  snapshot: versionedLayoutSchema,
  obsolete: z.boolean(),
  createdTabId: id.optional(),
  createdPaneId: id.optional(),
  focusedPaneId: id.optional(),
  releaseFailures: z.array(layoutReleaseFailureSchema).optional(),
  restored: layoutRestoredSchema.optional(),
  /** `end-if-idle` changed nothing: the terminal is busy or its state is unknown. */
  needsConfirmation: z.literal(true).optional(),
});

/**
 * One event on the layout watch stream (`/api/layout/watch`, NDJSON): sends the current snapshot on subscribe and reconnect,
 * then emits on each document version change. Includes only lightweight non-git info alongside the layout (first Terminal
 * places and user home dir) for consistent naming; repository projections refresh on the next full read (ADR-0017).
 */
type LayoutStreamEventSchema = z.ZodObject<{
  kind: z.ZodLiteral<"snapshot">;
  coreId: z.ZodOptional<z.ZodString>;
  snapshot: typeof versionedLayoutSchema;
  places: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  home: z.ZodOptional<z.ZodString>;
  repositories: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
  pendingRepositories: z.ZodOptional<z.ZodArray<z.ZodString>>;
}>;
export const layoutStreamEventSchema: LayoutStreamEventSchema = z.object({
  kind: z.literal("snapshot"),
  coreId: id.optional(),
  snapshot: versionedLayoutSchema,
  places: z.record(z.string(), z.string().max(4096)).optional(),
  home: z.string().max(4096).optional(),
  repositories: z.record(z.string(), z.unknown()).optional(),
  pendingRepositories: z.array(id).optional(),
});
export type LayoutStreamEvent = z.infer<typeof layoutStreamEventSchema>;

/** Maximum size of a single layout stream event: document cap is 1 MiB, leaving room for envelope fields. */
const MAX_LAYOUT_EVENT_LENGTH = 2 * 1024 * 1024;

/** Read layout events line by line; throws if an event exceeds the limit or trails off incomplete so the client reconnects with a fresh snapshot. */
export async function* readLayoutEvents(
  chunks: AsyncIterable<string>,
): AsyncGenerator<LayoutStreamEvent> {
  let pending = "";
  for await (const chunk of chunks) {
    pending += chunk;
    let start = 0;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n", start)) {
      if (end - start > MAX_LAYOUT_EVENT_LENGTH) throw new Error("Layout event exceeds limit.");
      yield layoutStreamEventSchema.parse(JSON.parse(pending.slice(start, end)));
      start = end + 1;
    }
    pending = pending.slice(start);
    if (pending.length > MAX_LAYOUT_EVENT_LENGTH) throw new Error("Layout event exceeds limit.");
  }
  if (pending) throw new Error("Incomplete layout event.");
}
export type LayoutReceipt = z.infer<typeof layoutReceiptSchema>;
