import { z } from "zod";

import { closedSpaceSchema } from "./document.ts";
import { id, name } from "./shared.ts";

// Layout intents: every write the Host daemon may apply to the shared layout document, plus the
// placement and launch options a Terminal creation carries (ADR-0008).

export const MAX_SPLIT_WEIGHT = 1_000_000;

const creationId = z.uuid();
const terminal = id;
const tabTarget = { spaceId: id, tabId: id };
const paneTarget = { ...tabTarget, paneId: id };
const direction: z.ZodEnum<{ right: "right"; down: "down"; left: "left"; up: "up" }> = z.enum([
  "right",
  "down",
  "left",
  "up",
]);
export type SplitDirection = z.infer<typeof direction>;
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

export const AGENT_PRESETS = ["claude", "codex", "opencode", "antigravity", "pi"] as const;
export type AgentPreset = (typeof AGENT_PRESETS)[number];
export const agentPresetSchema: z.ZodEnum<{ [Preset in AgentPreset]: Preset }> =
  z.enum(AGENT_PRESETS);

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
  disposition: z.ZodOptional<z.ZodEnum<{ keep: "keep"; end: "end"; "end-if-idle": "end-if-idle" }>>;
}>;
type CloseTabIntentSchema = z.ZodObject<{
  spaceId: z.ZodString;
  tabId: z.ZodString;
  kind: z.ZodLiteral<"close-tab">;
  disposition: z.ZodOptional<z.ZodEnum<{ keep: "keep"; end: "end" }>>;
}>;
/** Rename allows clearing (SIGO-197): an empty name restores auto-naming from the first Terminal's location. */
export const MAX_LAYOUT_NAME_LENGTH = 100;
const renameName = z.string().trim().max(MAX_LAYOUT_NAME_LENGTH);

type RenameIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"rename">;
  spaceId: z.ZodString;
  tabId: z.ZodOptional<z.ZodString>;
  name: z.ZodString;
}>;
type RenamePaneIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"rename-pane">;
  spaceId: z.ZodString;
  tabId: z.ZodString;
  paneId: z.ZodString;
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
type RestoreClosedIntentSchema = z.ZodObject<{
  kind: z.ZodLiteral<"restore-closed">;
  id: z.ZodUUID;
  closedSpace: typeof closedSpaceSchema;
  paneId: z.ZodOptional<z.ZodString>;
  spaceIndex: z.ZodNumber;
  tabIndex: z.ZodNumber;
  sharedTerminals: z.ZodArray<z.ZodString>;
}>;
export type LayoutIntentSchema = z.ZodDiscriminatedUnion<
  [
    CreateTerminalIntentSchema,
    SplitPaneIntentSchema,
    OpenFilePaneIntentSchema,
    ClosePaneIntentSchema,
    CloseTabIntentSchema,
    RenameIntentSchema,
    RenamePaneIntentSchema,
    MoveTabIntentSchema,
    ResizeSplitIntentSchema,
    ReorderSpacesIntentSchema,
    MovePaneIntentSchema,
    RestoreClosedIntentSchema,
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
  // `end-if-idle` ends only an idle shell; otherwise nothing changes and the receipt has `needsConfirmation`.
  z.object({
    kind: z.literal("close-pane"),
    ...paneTarget,
    disposition: z.enum(["keep", "end", "end-if-idle"]).optional(),
  }),
  z.object({ kind: z.literal("close-tab"), ...tabTarget, disposition: closeDisposition }),
  // Rename a Space (no tabId) or a Tab within it (with tabId) using one intent; empty name restores auto-naming.
  z.object({ kind: z.literal("rename"), spaceId: id, tabId: id.optional(), name: renameName }),
  // Separate from Space and Tab rename so older Host daemons reject the intent.
  z.object({ kind: z.literal("rename-pane"), ...paneTarget, name: renameName }),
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
  // Undo a close that kept its programs running: `closedSpace` is the Space before the close with only the affected Tab.
  // `paneId` names the one closed Pane; without it the whole Tab was closed. Replaying is safe: it never adds a second copy.
  z.object({
    kind: z.literal("restore-closed"),
    id: creationId,
    closedSpace: closedSpaceSchema,
    paneId: id.optional(),
    spaceIndex: z.number().int().nonnegative(),
    tabIndex: z.number().int().nonnegative(),
    /** Closed terminals other Panes were already showing, so a second Pane is intended. */
    sharedTerminals: z.array(id),
  }),
]);
export type LayoutIntent = z.infer<typeof layoutIntentSchema>;
export type RenamePaneIntent = Extract<LayoutIntent, { kind: "rename-pane" }>;
export type RestoreClosedIntent = Extract<LayoutIntent, { kind: "restore-closed" }>;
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
