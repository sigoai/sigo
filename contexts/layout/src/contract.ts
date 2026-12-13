import { z } from "zod";

const id = z.string().min(1).max(256);
const name = z.string().trim().min(1).max(100);
const version = z.number().int().nonnegative();

export const MAX_SPLIT_WEIGHT = 1_000_000;

const nodeBase = z.object({ id, type: z.string() });
const nodeAppearance: z.ZodObject<{
  id: z.ZodString;
  type: z.ZodString;
  title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  size: z.ZodOptional<
    z.ZodNullable<
      z.ZodObject<{
        weight: z.ZodOptional<z.ZodNumber>;
      }>
    >
  >;
}> = nodeBase.extend({
  title: z.string().nullish(),
  size: z.object({ weight: z.number().positive().optional() }).nullish(),
});

export const layoutFileContentSchema: z.ZodObject<
  {
    path: z.ZodString;
  },
  z.core.$loose
> = z.looseObject({
  path: z.string().min(1).max(4096),
});
export type LayoutFileContent = z.infer<typeof layoutFileContentSchema>;

export const layoutBlockContentSchema: z.ZodObject<
  {
    terminal: z.ZodOptional<z.ZodString>;
    file: z.ZodOptional<typeof layoutFileContentSchema>;
  },
  z.core.$loose
> = z.looseObject({
  terminal: id.optional(),
  file: layoutFileContentSchema.optional(),
});
export type LayoutBlockContent = z.infer<typeof layoutBlockContentSchema>;

export type LayoutNode = z.infer<typeof nodeAppearance> & {
  children?: LayoutNode[] | undefined;
  content?: LayoutBlockContent | null | undefined;
};

const nodeSchema: z.ZodType<LayoutNode> = z.union([
  nodeAppearance.extend({
    type: z.literal("block"),
    content: layoutBlockContentSchema.nullish(),
  }),
  nodeAppearance.extend({
    type: z.enum(["row", "column"]),
    get children() {
      return z.array(nodeSchema);
    },
  }),
  nodeBase.refine(({ type }) => type !== "block" && type !== "row" && type !== "column"),
]);

const tab = z.looseObject({ id, name: z.string().nullish(), root: nodeSchema });
const space = z.looseObject({
  id,
  name: z.string().nullish(),
  /** Actual Terminal launch directory (SIGO-197): when the first Terminal's directory is unavailable, other clients use this for auto-naming and inferring the checkout. */
  folder: z.string().nullish(),
  tabs: z.array(tab),
});
const snapshotShape: z.ZodObject<
  {
    spaces: z.ZodArray<
      z.ZodObject<
        {
          id: z.ZodString;
          name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
          folder: z.ZodOptional<z.ZodNullable<z.ZodString>>;
          tabs: z.ZodArray<
            z.ZodObject<
              {
                id: z.ZodString;
                name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
                root: z.ZodType<LayoutNode, unknown, z.core.$ZodTypeInternals<LayoutNode>>;
              },
              z.core.$loose
            >
          >;
        },
        z.core.$loose
      >
    >;
  },
  z.core.$loose
> = z.looseObject({ spaces: z.array(space) });
export type LayoutSnapshot = z.infer<typeof snapshotShape>;
/** One herdr-core Space in a layout snapshot. */
export type LayoutSpace = LayoutSnapshot["spaces"][number];
const layoutSnapshotSchema = z.custom<LayoutSnapshot>(
  // Validate recognizable structure while preserving any extra JSON properties from core on write-back.
  (value) => snapshotShape.safeParse(value).success,
);

export const layoutVersionSchema: z.ZodObject<{
  version: z.ZodNumber;
}> = z.object({ version });
export const versionedLayoutSchema: z.ZodObject<{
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
}> = layoutVersionSchema.extend({
  value: layoutSnapshotSchema.nullable(),
});
export type VersionedLayout = z.infer<typeof versionedLayoutSchema>;

export const worktreeReceiptSchema: z.ZodObject<{
  spaceId: z.ZodString;
  checkout: z.ZodString;
  snapshot: typeof versionedLayoutSchema;
}> = z.object({
  spaceId: z.string().min(1).max(256),
  checkout: z.string().min(1).max(4096),
  snapshot: versionedLayoutSchema,
});
export type WorktreeReceipt = z.infer<typeof worktreeReceiptSchema>;

const creationId = z.uuid();
const terminal = id;
const tabTarget = { spaceId: id, tabId: id };
const paneTarget = { ...tabTarget, paneId: id };
const direction: z.ZodEnum<{ right: "right"; down: "down" }> = z.enum(["right", "down"]);
type SplitTarget = {
  paneId: z.ZodString;
  spaceId: z.ZodString;
  tabId: z.ZodString;
  direction: typeof direction;
};
const splitTarget: SplitTarget = { ...paneTarget, direction };
/** Launch directory provided by the client (absolute path on target machine); environment uses it if valid, otherwise falls back to home. */
const folder = z.string().trim().min(1).max(4096);

/** Where to place the new Terminal: a new Space, a new Tab in a Space, or a split of a Pane (ADR-0008). */
type TerminalPlacementSchema = z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      kind: z.ZodLiteral<"space">;
      name: z.ZodOptional<z.ZodString>;
      folder: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{ kind: z.ZodLiteral<"tab">; spaceId: z.ZodString }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"tab-current-directory">;
      spaceId: z.ZodString;
      terminal: z.ZodNullable<z.ZodString>;
    }>,
    z.ZodObject<SplitTarget & { kind: z.ZodLiteral<"split"> }>,
    z.ZodObject<
      SplitTarget & {
        kind: z.ZodLiteral<"split-current-directory">;
        terminal: z.ZodNullable<z.ZodString>;
      }
    >,
  ],
  "kind"
>;
export const terminalPlacementSchema: TerminalPlacementSchema = z.discriminatedUnion("kind", [
  // Name for a new Space is optional: if omitted (or cleared later), auto-name from the first Terminal's checkout/directory (SIGO-197).
  // `folder` is the actual cwd of the focused Terminal on the target machine when clicking "+"; falls back to home if omitted or invalid.
  z.object({ kind: z.literal("space"), name: name.optional(), folder: folder.optional() }),
  z.object({ kind: z.literal("tab"), spaceId: id }),
  // Separate placement kind so older environments reject direct tab creation cleanly instead of ignoring directory inheritance.
  z.object({
    kind: z.literal("tab-current-directory"),
    spaceId: id,
    terminal: terminal.nullable(),
  }),
  z.object({ ...splitTarget, kind: z.literal("split") }),
  // Separate placement kind so older environments reject the request instead of ignoring directory inheritance and starting elsewhere.
  z.object({
    ...splitTarget,
    kind: z.literal("split-current-directory"),
    terminal: terminal.nullable(),
  }),
]);
export type TerminalPlacement = z.infer<typeof terminalPlacementSchema>;

export const AGENT_PRESETS = ["claude", "codex", "opencode", "antigravity"] as const;
export type AgentPreset = (typeof AGENT_PRESETS)[number];
const agentPresetSchema: z.ZodEnum<{ [Preset in AgentPreset]: Preset }> = z.enum(AGENT_PRESETS);

/** What to launch: a login shell, a custom command, or a supported agent preset. */
type TerminalLaunchSchema = z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ kind: z.ZodLiteral<"shell"> }>,
    z.ZodObject<{ kind: z.ZodLiteral<"command">; command: z.ZodString }>,
    z.ZodObject<{ kind: z.ZodLiteral<"agent-preset">; preset: typeof agentPresetSchema }>,
  ],
  "kind"
>;
export const MAX_TERMINAL_COMMAND_LENGTH = 1000;
export const terminalLaunchSchema: TerminalLaunchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("shell") }),
  z.object({
    kind: z.literal("command"),
    command: z.string().trim().min(1).max(MAX_TERMINAL_COMMAND_LENGTH),
  }),
  z.object({ kind: z.literal("agent-preset"), preset: agentPresetSchema }),
]);
export type TerminalLaunch = z.infer<typeof terminalLaunchSchema>;

/** Name for a new worktree: reuses core Terminal name charset (ADR-0008); single directory segment without `.` or `/`. */
export const worktreeNameSchema: z.ZodString = z.string().regex(/^[a-z0-9_-]{1,32}$/);

/**
 * Branch name for a new worktree: rejects obviously invalid names here (leading `-` looks like an option, `@{` expands
 * in git, whitespace and control chars); environment runs `git check-ref-format --branch` as the final check.
 */
export const worktreeBranchSchema: z.ZodString = z
  .string()
  .min(1)
  .max(255)
  .regex(/^(?!-)(?!.*@\{)[^\s\p{Cc}]+$/u);

/** Create a worktree (ADR-0008): placed at `<repo-name>.worktrees/<name>` next to the Space's repo, branching from the selected worktree's HEAD. */
type NewWorktreeSchema = z.ZodObject<{ name: z.ZodString; branch: z.ZodString }>;
export const newWorktreeSchema: NewWorktreeSchema = z.object({
  name: worktreeNameSchema,
  branch: worktreeBranchSchema,
});
export type NewWorktree = z.infer<typeof newWorktreeSchema>;

type CreateTerminalIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"create-terminal">;
  id: z.ZodUUID;
  placement: TerminalPlacementSchema;
  run: TerminalLaunchSchema;
  worktree: z.ZodNullable<z.ZodString>;
  newWorktree: z.ZodOptional<NewWorktreeSchema>;
  name: z.ZodOptional<z.ZodString>;
}>;
/** Whether `value` is a clean absolute file path on a target core (POSIX `/...`, Windows drive `C:\...` / `C:/...`, or UNC `\\...`). */
export function isAbsoluteFilePath(value: string): boolean {
  if (value.length === 0 || value.length > 4096) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

const absoluteFilePath: z.ZodString = z
  .string()
  .min(1)
  .max(4096)
  .refine(isAbsoluteFilePath, "Expected an absolute file path on the target core.");

type SplitPaneIntentSchema = z.ZodObject<{
  id: z.ZodUUID;
  terminal: z.ZodString;
  direction: typeof direction;
  paneId: z.ZodString;
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"split-pane">;
}>;
type OpenFilePaneIntentSchema = z.ZodObject<{
  id: z.ZodUUID;
  path: z.ZodString;
  direction: typeof direction;
  paneId: z.ZodString;
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"open-file-pane">;
}>;
/** What to do with Terminals inside a closed Pane or Tab: `keep` leaves them running (default; clears shared labels to prevent reattach), `end` terminates them. */
const closeDisposition = z.enum(["keep", "end"]).optional();

type ClosePaneIntentSchema = z.ZodObject<{
  paneId: z.ZodString;
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"close-pane">;
  disposition: z.ZodOptional<z.ZodEnum<{ keep: "keep"; end: "end" }>>;
}>;
type CloseTabIntentSchema = z.ZodObject<{
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"close-tab">;
  disposition: z.ZodOptional<z.ZodEnum<{ keep: "keep"; end: "end" }>>;
}>;
/** Rename allows clearing (SIGO-197): an empty name restores auto-naming from the first Terminal's location. */
const renameName = z.string().trim().max(100);

type RenameIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"rename">;
  spaceId: z.ZodString;
  tabId: z.ZodOptional<z.ZodString>;
  name: z.ZodString;
}>;
type MoveTabIntentSchema = z.ZodObject<{
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"move-tab">;
  index: z.ZodNumber;
}>;
type SplitSizeSchema = z.ZodObject<{ id: z.ZodString; weight: z.ZodNumber }>;
type ResizeSplitIntentSchema = z.ZodObject<{
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"resize-split">;
  splitId: z.ZodString;
  sizes: z.ZodArray<SplitSizeSchema>;
}>;
/** Full Space order in the sidebar after checkout grouping (SIGO-198); ID set must match the current document or it is treated as obsolete. */
type ReorderSpacesIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"reorder-spaces">;
  order: z.ZodArray<z.ZodString>;
}>;
export const movePaneZoneSchema: z.ZodEnum<{
  left: "left";
  right: "right";
  top: "top";
  bottom: "bottom";
  center: "center";
}> = z.enum(["left", "right", "top", "bottom", "center"]);
export type MovePaneZone = z.infer<typeof movePaneZoneSchema>;
type MovePaneTargetSchema = z.ZodObject<{
  paneId: z.ZodString;
  zone: typeof movePaneZoneSchema;
}>;
const movePaneTargetSchema: MovePaneTargetSchema = z
  .object({ paneId: id, zone: movePaneZoneSchema })
  .refine((target) => !(target.paneId === "root" && target.zone === "center"), {
    message: "Root target cannot use center zone.",
  });
export type MovePaneTarget = z.infer<typeof movePaneTargetSchema>;
type MovePaneIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"move-pane">;
  spaceId: z.ZodString;
  tabId: z.ZodString;
  paneId: z.ZodString;
  id: z.ZodOptional<z.ZodUUID>;
  target: MovePaneTargetSchema;
}>;
type LayoutIntentSchema = z.ZodDiscriminatedUnion<
  [
    CreateTerminalIntentSchema,
    SplitPaneIntentSchema,
    OpenFilePaneIntentSchema,
    ClosePaneIntentSchema,
    CloseTabIntentSchema,
    RenameIntentSchema,
    MoveTabIntentSchema,
    ResizeSplitIntentSchema,
    ReorderSpacesIntentSchema,
    MovePaneIntentSchema,
  ],
  "kind"
>;

export const layoutIntentSchema: LayoutIntentSchema = z.discriminatedUnion("kind", [
  // Create Terminal (ADR-0008): environment runs the Terminal via core first, then writes layout by placement (kills it if layout write fails).
  // `worktree` is a worktree identifier from repository projection, resolved to cwd by environment; null when Space is not in a repo (uses home).
  // When `newWorktree` is provided, create that worktree first (branching from `worktree`'s HEAD) and launch the Terminal inside it.
  // `name` is the task name: written to Terminal labels, Pane title, and Tab name when placed in a new Tab.
  z.object({
    kind: z.literal("create-terminal"),
    id: creationId,
    placement: terminalPlacementSchema,
    run: terminalLaunchSchema,
    worktree: z.string().min(1).max(4096).nullable(),
    newWorktree: newWorktreeSchema.optional(),
    name: name.optional(),
  }),
  // Place an existing Terminal into a new Pane beside the focused Pane.
  z.object({
    kind: z.literal("split-pane"),
    ...paneTarget,
    id: creationId,
    terminal,
    direction,
  }),
  // Pin a file into a File Pane beside the target Pane (ADR-0039, SIGO-432); focuses existing block if the same path is already open in this Tab.
  z.object({
    kind: z.literal("open-file-pane"),
    ...paneTarget,
    id: creationId,
    path: absoluteFilePath,
    direction,
  }),
  z.object({ kind: z.literal("close-pane"), ...paneTarget, disposition: closeDisposition }),
  z.object({ kind: z.literal("close-tab"), ...tabTarget, disposition: closeDisposition }),
  // Rename a Space (no tabId) or a Tab within it (with tabId) using one intent; empty name restores auto-naming.
  z.object({ kind: z.literal("rename"), spaceId: id, tabId: id.optional(), name: renameName }),
  // Move a Tab to index within the same Space (0-based; clamped to the end if out of bounds).
  z.object({ kind: z.literal("move-tab"), ...tabTarget, index: z.number().int().nonnegative() }),
  // Persist Pane weights after dragging a divider: `splitId` is the row/column node and `sizes` lists all children in order.
  // Treated as obsolete without writing if children changed concurrently (split, closed, or reordered by another device).
  z.object({
    kind: z.literal("resize-split"),
    ...tabTarget,
    splitId: id,
    sizes: z
      .array(z.object({ id, weight: z.number().positive().max(MAX_SPLIT_WEIGHT) }))
      .min(2)
      .max(64),
  }),
  // Write back Space order grouped by checkout to the shared document (SIGO-198), converging with Herdr App's `space.move`.
  // Reorders existing Spaces only; treated as obsolete without writing if the ID set changed concurrently.
  z.object({ kind: z.literal("reorder-spaces"), order: z.array(id).max(1024) }),
  // Move or swap a Pane within the same Tab (SIGO-433): target is another pane (`left`/`right`/`top`/`bottom`/`center`) or `"root"` (`left`/`right`/`top`/`bottom`).
  // Optional `id` UUID allows client prediction and server application to derive matching wrapper group IDs via `layoutIds`.
  z.object({
    kind: z.literal("move-pane"),
    ...paneTarget,
    id: creationId.optional(),
    target: movePaneTargetSchema,
  }),
]);
export type LayoutIntent = z.infer<typeof layoutIntentSchema>;
export type MovePaneIntent = Extract<LayoutIntent, { kind: "move-pane" }>;

/** Intent kinds recognized by the environment. */
export const layoutIntentKinds: readonly LayoutIntent["kind"][] = layoutIntentSchema.options.map(
  (option) => option.shape.kind.value,
);

/**
 * True when the intent kind in the body is unrecognized (such as `create-space` / `create-tab` removed in SIGO-111).
 * Environment replies with `unsupported_intent` to distinguish protocol changes from malformed `invalid_request` (ADR-0008).
 */
export function isUnsupportedIntent(body: unknown): boolean {
  const kind = z.object({ intent: z.object({ kind: z.string() }) }).safeParse(body);
  return kind.success && !(layoutIntentKinds as readonly string[]).includes(kind.data.intent.kind);
}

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
}> = z.object({
  snapshot: versionedLayoutSchema,
  obsolete: z.boolean(),
  createdTabId: id.optional(),
  createdPaneId: id.optional(),
  focusedPaneId: id.optional(),
  releaseFailures: z.array(layoutReleaseFailureSchema).optional(),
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
}>;
export const layoutStreamEventSchema: LayoutStreamEventSchema = z.object({
  kind: z.literal("snapshot"),
  coreId: id.optional(),
  snapshot: versionedLayoutSchema,
  places: z.record(z.string(), z.string().max(4096)).optional(),
  home: z.string().max(4096).optional(),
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

export interface TerminalSpace {
  spaceId: string;
  /** Space display name; when unnamed in layout, falls back to first Terminal's location, then "Space N" by layout index. */
  name: string;
}

/** Sources for Space display name: git checkout root, first Terminal place, and target machine user home dir. */
export interface SpaceNameSources {
  /** Space checkout root; preferred when repository projection is present so worktree names aren't masked by subdirectories. */
  checkoutPath?: string | null | undefined;
  /** Place of the first Terminal with a cwd; used when no repo is present, matching Herdr App's place. */
  place?: string | null | undefined;
  /** Target machine user home dir; used solely to display home as `~` (matching Herdr App's `folder_name`). */
  home?: string | null | undefined;
}

/** Display name for a folder: final path segment, or `~` for the home directory (matching Herdr App's `folder_name`). */
export function folderName(
  path: string | null | undefined,
  home?: string | null,
): string | undefined {
  const full = path?.trim();
  if (!full) return undefined;
  const trimmed = full.replace(/[\\/]+$/, "");
  const homePath = home?.trim().replace(/[\\/]+$/, "");
  if (homePath && trimmed === homePath) return "~";
  if (!trimmed) return full.slice(0, 1);
  return trimmed.split(/[\\/]/).findLast(Boolean) ?? trimmed;
}

/**
 * Space display name: explicit name > checkout/first Terminal place folder > Space folder > "Space N".
 * Matches Herdr App's `space_name()`: follows the first Terminal's cwd rather than staying on the initial folder.
 */
export function spaceDisplayName(
  space: { name?: string | null | undefined; folder?: string | null | undefined },
  index: number,
  sources?: SpaceNameSources,
): string {
  const path = sources?.checkoutPath || sources?.place || space.folder;
  return space.name?.trim() || folderName(path, sources?.home) || `Space ${index + 1}`;
}

/**
 * Space place: the first Terminal with a cwd in layout order, or the Space's `folder` (first Terminal's initial dir).
 * Shared by repository projection and display naming so name and branch never come from different directories (ADR-0019).
 */
export function spacePlace(
  space: LayoutSpace,
  cwds: ReadonlyMap<string, string>,
): string | undefined {
  for (const terminal of paneTerminals(space)) {
    const cwd = cwds.get(terminal);
    if (cwd) return cwd;
  }
  const folder = space.folder;
  return typeof folder === "string" && folder.trim() ? folder.trim() : undefined;
}

/** Places of all Spaces in a layout, indexed by Space ID; Spaces with no resolvable place are omitted. */
export function spacePlaces(
  document: LayoutSnapshot | null | undefined,
  cwds: ReadonlyMap<string, string>,
): Record<string, string> {
  const places: Record<string, string> = {};
  for (const space of document?.spaces ?? []) {
    const place = spacePlace(space, cwds);
    if (place) places[space.id] = place;
  }
  return places;
}

function containsTerminal(node: LayoutNode, terminal: string): boolean {
  if (node.type === "row" || node.type === "column")
    return (node.children ?? []).some((child) => containsTerminal(child, terminal));
  return node.type === "block" && node.content?.terminal === terminal;
}

/** Compute a display name from a Space and its layout index; callers pass the same `spaceName()` used by the sidebar. */
export type SpaceNameOf = (space: LayoutSpace, index: number) => string;

/**
 * Space owning a Terminal: first occurrence in layout document order.
 * Returns undefined when the Terminal is not in any Pane (or layout hasn't loaded), letting callers fall back to another subtitle.
 */
export function spaceOfTerminal(
  document: LayoutSnapshot | null | undefined,
  terminal: string,
  nameOf: SpaceNameOf = spaceDisplayName,
): TerminalSpace | undefined {
  if (!terminal) return undefined;
  const spaces = document?.spaces ?? [];
  for (const [index, space] of spaces.entries()) {
    if (space.tabs.some(({ root }) => containsTerminal(root, terminal)))
      return { spaceId: space.id, name: nameOf(space, index) };
  }
  return undefined;
}

function collectTerminals(node: LayoutNode, into: string[]): void {
  if (node.type === "row" || node.type === "column")
    for (const child of node.children ?? []) collectTerminals(child, into);
  else if (node.type === "block" && node.content?.terminal) into.push(node.content.terminal);
}

/** True when a layout node is a terminal block. */
export function isTerminalPane(node: LayoutNode): boolean {
  return node.type === "block" && typeof node.content?.terminal === "string";
}

/** True when a layout node is a File pane block (`content.file.path`). */
export function isFilePane(node: LayoutNode): boolean {
  return node.type === "block" && typeof node.content?.file?.path === "string";
}

/** Find the first File pane block hosting `path` in a Tab layout tree. */
export function findFilePane(node: LayoutNode, path: string): LayoutNode | undefined {
  if (node.type === "block") return node.content?.file?.path === path ? node : undefined;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const found = findFilePane(child, path);
    if (found) return found;
  }
  return undefined;
}

function collectFiles(node: LayoutNode, into: string[]): void {
  if (node.type === "row" || node.type === "column")
    for (const child of node.children ?? []) collectFiles(child, into);
  else if (node.type === "block" && typeof node.content?.file?.path === "string")
    into.push(node.content.file.path);
}

/** File paths in a Pane tree in layout order (depth-first). */
export function nodeFiles(node: LayoutNode): string[] {
  const files: string[] = [];
  collectFiles(node, files);
  return files;
}

/** Terminals in a Pane tree in layout order, one entry per Pane (a Terminal in two Panes appears twice). */
export function nodeTerminals(node: LayoutNode): string[] {
  const terminals: string[] = [];
  collectTerminals(node, terminals);
  return terminals;
}

/** Terminals across all Panes in all Tabs of a Space in layout order, one entry per Pane (a Terminal in two Panes appears twice). */
export function paneTerminals(space: LayoutSpace): string[] {
  const terminals: string[] = [];
  for (const { root } of space.tabs) {
    for (const terminal of nodeTerminals(root)) terminals.push(terminal);
  }
  return terminals;
}

export { layoutIds } from "./ids.ts";
export { applyMovePane, type MovePaneInput, type MovePaneResult } from "./move-pane.ts";

export {
  OPEN_SPACE_COMMAND,
  spacePaletteItems,
  type SpacePaletteSnapshot,
} from "./palette-items.ts";
