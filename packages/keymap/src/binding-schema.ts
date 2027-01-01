import { z } from "zod";

import { isShortcutId, type ShortcutId } from "./desktop-defaults.ts";
import {
  DESKTOP_TERMINAL_EXIT_CANDIDATES,
  WEB_TERMINAL_EXIT_CANDIDATES,
  type DesktopTerminalExit,
  type WebTerminalExit,
} from "./terminal-focus.ts";

const platforms = ["macos", "windows", "linux", "other"] as const;
const modifierNames = ["Control", "Alt", "Shift", "Meta"] as const;
const scopeNames = ["workbench", "terminal"] as const;

export type KeyboardPlatform = (typeof platforms)[number];
export type ShortcutModifier = (typeof modifierNames)[number];
export type BindingScope = (typeof scopeNames)[number];

export type ShortcutTrigger =
  | { kind: "character"; key: string; modifiers: ShortcutModifier[] }
  | { kind: "named"; key: string; modifiers: ShortcutModifier[] }
  | { kind: "physical"; code: string; modifiers: ShortcutModifier[] };

type OverrideFor<Action extends string> = { action: Action; scope: BindingScope } & (
  | {
      kind: "bind";
      trigger: ShortcutTrigger;
      aliases?: ShortcutTrigger[] | undefined;
      allowProgramInput?: boolean | undefined;
      keepDefault?: boolean | undefined;
    }
  | { kind: "unbound" }
  | { kind: "disabled" }
  | { kind: "terminal"; scope: "terminal"; triggers: ShortcutTrigger[] }
);
export type ShortcutOverride = OverrideFor<ShortcutId>;

type PreferencesFields<Action extends string = ShortcutId> = {
  version: 3;
  platform: KeyboardPlatform;
  autoCopy: boolean;
  bindings: OverrideFor<Action>[];
  optionMode?: TerminalOptionMode | undefined;
  /** Whether Command pressed twice shows all panes on Desktop. Absent means it does. */
  doubleCommand?: boolean | undefined;
};
const terminalOptionModes = {
  native: "native",
  leftAlt: "leftAlt",
  rightAlt: "rightAlt",
  bothAlt: "bothAlt",
} as const;
export const terminalOptionModeSchema: z.ZodEnum<typeof terminalOptionModes> =
  z.enum(terminalOptionModes);
export type TerminalOptionMode = z.infer<typeof terminalOptionModeSchema>;
export type KeyboardPreferences = PreferencesFields &
  (
    | { host: "web"; terminalExit?: WebTerminalExit | undefined }
    | { host: "desktop"; terminalExit?: DesktopTerminalExit | undefined }
  );

export const keyboardPlatformSchema: z.ZodType<KeyboardPlatform> = z.enum(platforms);
const modifier = z.enum(modifierNames);
const modifiers = z
  .array(modifier)
  .max(4)
  .refine((keys) => new Set(keys).size === keys.length);
const code = z
  .string()
  .regex(
    /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Arrow(?:Up|Down|Left|Right)|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Comma|Enter|Equal|Clear|ParenLeft|ParenRight)|Intl(?:Backslash|Ro|Yen)|Backquote|Backslash|Bracket(?:Left|Right)|Comma|Equal|Minus|Period|Quote|Semicolon|Slash|Space|Enter|Escape|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Pause|ContextMenu)$/,
  );
const character = z.string().refine((key) => /^\P{C}$/u.test(key));
const namedKey = z
  .string()
  .regex(
    /^(?:F(?:[1-9]|1[0-9]|2[0-4])|Arrow(?:Up|Down|Left|Right)|Enter|Escape|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Clear|Pause|PrintScreen|ContextMenu)$/,
  );

export const shortcutTriggerSchema: z.ZodType<ShortcutTrigger> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("character"), key: character, modifiers }),
  z.strictObject({ kind: z.literal("physical"), code, modifiers }),
  z.strictObject({ kind: z.literal("named"), key: namedKey, modifiers }),
]);

function overrideSchema<Action extends string>(action: z.ZodType<Action>) {
  const fields = { action, scope: z.enum(scopeNames) };
  return z.discriminatedUnion("kind", [
    z.strictObject({
      ...fields,
      kind: z.literal("bind"),
      trigger: shortcutTriggerSchema,
      aliases: z.array(shortcutTriggerSchema).max(4).optional(),
      allowProgramInput: z.boolean().optional(),
      keepDefault: z.boolean().optional(),
    }),
    z.strictObject({ ...fields, kind: z.literal("unbound") }),
    z.strictObject({ ...fields, kind: z.literal("disabled") }),
    z.strictObject({
      ...fields,
      kind: z.literal("terminal"),
      scope: z.literal("terminal"),
      triggers: z.array(shortcutTriggerSchema).max(5),
    }),
  ]);
}

const maximumBindings = 64;
function uniqueActions(entries: readonly { action: string }[]): boolean {
  return new Set(entries.map(({ action }) => action)).size === entries.length;
}

export const shortcutOverrideSchema: z.ZodType<ShortcutOverride> = overrideSchema(
  z.custom<ShortcutId>(isShortcutId),
);

/**
 * Commands that no longer exist. A saved override for one is dropped when it is read, because one
 * unknown action would otherwise reject the whole file and every other custom binding with it.
 */
const RETIRED_ACTIONS: ReadonlySet<unknown> = new Set(["move-tab"]);

function dropRetiredActions(bindings: unknown): unknown {
  if (!Array.isArray(bindings)) return bindings;
  return bindings.filter(
    (entry: unknown) =>
      !(
        typeof entry === "object" &&
        entry !== null &&
        "action" in entry &&
        RETIRED_ACTIONS.has(entry.action)
      ),
  );
}

export const shortcutOverridesSchema: z.ZodType<ShortcutOverride[]> = z.preprocess(
  dropRetiredActions,
  z.array(shortcutOverrideSchema).max(maximumBindings).refine(uniqueActions),
);

const preferencesFields = {
  version: z.literal(3),
  platform: keyboardPlatformSchema,
  autoCopy: z.boolean(),
  bindings: shortcutOverridesSchema,
  optionMode: terminalOptionModeSchema.optional(),
  doubleCommand: z.boolean().optional(),
};

export const keyboardPreferencesSchema: z.ZodType<KeyboardPreferences> = z.discriminatedUnion(
  "host",
  [
    z.strictObject({
      ...preferencesFields,
      host: z.literal("web"),
      terminalExit: z.enum(WEB_TERMINAL_EXIT_CANDIDATES).optional(),
    }),
    z.strictObject({
      ...preferencesFields,
      host: z.literal("desktop"),
      terminalExit: z.enum(DESKTOP_TERMINAL_EXIT_CANDIDATES).optional(),
    }),
  ],
);

export const MAXIMUM_KEYBOARD_BACKUP_BYTES = 32_768;
const backupVersionSchema = z.object({ version: z.number().int() });
const unknownAction = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
export type KeyboardPreferencesBackup = PreferencesFields<string> &
  Pick<KeyboardPreferences, "host">;

const backupSchema: z.ZodType<KeyboardPreferencesBackup> = z.strictObject({
  ...preferencesFields,
  host: z.enum(["web", "desktop"]),
  bindings: z.array(overrideSchema(unknownAction)).max(maximumBindings).refine(uniqueActions),
});

export type KeyboardBackupRead =
  | { status: "ready"; value: KeyboardPreferencesBackup }
  | { status: "size" | "version" | "entries" | "invalid" };

function exceedsBackupSize(raw: string): boolean {
  if (raw.length > MAXIMUM_KEYBOARD_BACKUP_BYTES) return true;
  let bytes = 0;
  for (const character of raw) {
    const code = character.charCodeAt(0);
    bytes += character.length === 2 ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes > MAXIMUM_KEYBOARD_BACKUP_BYTES) return true;
  }
  return false;
}

export function parseKeyboardPreferencesBackup(raw: string): KeyboardBackupRead {
  if (exceedsBackupSize(raw)) return { status: "size" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "invalid" };
  }
  const version = backupVersionSchema.safeParse(value);
  if (version.success && version.data.version !== 3) return { status: "version" };
  if (
    typeof value === "object" &&
    value !== null &&
    "bindings" in value &&
    Array.isArray(value.bindings) &&
    value.bindings.length > maximumBindings
  )
    return { status: "entries" };
  const parsed = backupSchema.safeParse(value);
  return parsed.success ? { status: "ready", value: parsed.data } : { status: "invalid" };
}
