import {
  DESKTOP_TERMINAL_EXIT,
  keyboardPlatformSchema,
  keyboardPreferencesSchema,
  webKeyboardHost,
  WEB_TERMINAL_EXIT_CANDIDATES,
  type DesktopTerminalExit,
  type KeyboardPreferences,
  type ShortcutOverride,
  type TerminalOptionMode,
} from "@sigo/keymap";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const terminalExitSchema = z.enum(WEB_TERMINAL_EXIT_CANDIDATES);
const legacyPreferencesSchema = z.strictObject({
  version: z.literal(1),
  platform: keyboardPlatformSchema,
  host: z.literal("web"),
  terminalExit: terminalExitSchema,
});

const autoCopyFields = {
  version: z.literal(2),
  platform: keyboardPlatformSchema,
  autoCopy: z.boolean(),
};

const previousPreferencesSchema = z.discriminatedUnion("host", [
  z.strictObject({
    ...autoCopyFields,
    host: z.literal("web"),
    terminalExit: terminalExitSchema.optional(),
  }),
  z.strictObject({ ...autoCopyFields, host: z.literal("desktop") }),
]);

export const terminalKeyboardPreferencesSchema = z.union([
  legacyPreferencesSchema,
  previousPreferencesSchema,
  keyboardPreferencesSchema,
]);

type Host = KeyboardPreferences["host"];
type Calibration = DesktopTerminalExit | "missing" | "invalid" | "unavailable";
const storedPreferencesSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    raw: z.string(),
    value: terminalKeyboardPreferencesSchema,
  }),
  z.object({
    status: z.literal("invalid"),
    raw: z.string(),
    reason: z.enum(["malformed", "version", "scope", "size"]),
  }),
  z.object({ status: z.literal("missing"), raw: z.null() }),
  z.object({ status: z.literal("unavailable") }),
]);

type StoredPreferences = z.infer<typeof storedPreferencesSchema>;

const maximumPreferencesLength = 32_768;
const storedVersionSchema = z.object({ version: z.number().int() });
const unavailable = { status: "unavailable" } as const;

function createKeyboardPreferences(host: Host, platform: KeyboardPreferences["platform"]) {
  const key = {
    name: `sigo:keyboard:${host}:${platform}`,
    medium: "localStorage",
    retention: "device",
  } as const;
  const store = createPersistedStore({
    key,
    schema: storedPreferencesSchema,
    storage: localPreferenceStorage,
    defaultValue: { status: "missing", raw: null },
    storageReadFailureValue: unavailable,
    decode: (raw) => decodePreferences(raw, host, platform),
    encode: (stored) => {
      if (stored.status !== "ready") throw new TypeError("Keyboard preferences are not ready");
      return stored.raw;
    },
    register: true,
  });
  return { key: key.name, store };
}

const keyboardPreferences = new Map<string, ReturnType<typeof createKeyboardPreferences>>();

function preferencesFor(host: Host, platform = webKeyboardHost(navigator.userAgent).platform) {
  const scope = `${host}:${platform}`;
  let preferences = keyboardPreferences.get(scope);
  if (!preferences) {
    preferences = createKeyboardPreferences(host, platform);
    keyboardPreferences.set(scope, preferences);
  }
  return preferences;
}

function read(
  host: Host,
  platform = webKeyboardHost(navigator.userAgent).platform,
): StoredPreferences {
  const { key, store } = preferencesFor(host, platform);
  let raw: string | null;
  try {
    raw = localPreferenceStorage.getItem(key);
  } catch {
    return unavailable;
  }
  const cached = store.getState();
  if (cached.status !== "unavailable" && cached.raw === raw) return cached;
  // Before a storage event arrives, a reader can already see the other writer's bytes.
  store.rehydrate();
  return store.getState();
}

function decodePreferences(
  raw: string,
  host: Host,
  platform: KeyboardPreferences["platform"],
): Extract<StoredPreferences, { raw: string }> {
  if (raw.length > maximumPreferencesLength) return { status: "invalid", raw, reason: "size" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "invalid", raw, reason: "malformed" };
  }
  const version = storedVersionSchema.safeParse(value);
  if (version.success && ![1, 2, 3].includes(version.data.version))
    return { status: "invalid", raw, reason: "version" };
  const parsed = terminalKeyboardPreferencesSchema.safeParse(value);
  if (!parsed.success) return { status: "invalid", raw, reason: "malformed" };
  if (parsed.data.platform !== platform || parsed.data.host !== host)
    return { status: "invalid", raw, reason: "scope" };
  return { status: "ready", raw, value: parsed.data };
}

function storedTerminalExit(stored: StoredPreferences): DesktopTerminalExit | undefined {
  if (stored.status === "ready" && "terminalExit" in stored.value) return stored.value.terminalExit;
}

function calibration(host: Host, stored: StoredPreferences): Calibration {
  if (host === "desktop") return storedTerminalExit(stored) ?? DESKTOP_TERMINAL_EXIT;
  if (stored.status !== "ready") return stored.status;
  return storedTerminalExit(stored) ?? "missing";
}

export function readTerminalExit(host: Host): DesktopTerminalExit | undefined {
  return effectiveTerminalExit(calibration(host, read(host)));
}

export function effectiveTerminalExit(calibration: Calibration): DesktopTerminalExit | undefined {
  return calibration === "invalid" || calibration === "missing" || calibration === "unavailable"
    ? undefined
    : calibration;
}

function autoCopyEnabled(stored: StoredPreferences): boolean {
  return stored.status === "ready" && stored.value.version !== 1 && stored.value.autoCopy;
}

const emptyOverrides: readonly ShortcutOverride[] = [];

export function subscribeKeyboardPreferences(listener: () => void) {
  const web = preferencesFor("web").store.subscribe(listener);
  const desktop = preferencesFor("desktop").store.subscribe(listener);
  return () => {
    web();
    desktop();
  };
}

export function useTerminalKeyboardCalibration(host: Host = "web"): Calibration {
  return useStore(preferencesFor(host).store, (stored) => calibration(host, stored));
}

type SaveResult =
  | "saved"
  | "changed"
  | "preview-changed"
  | "invalid"
  | "unavailable"
  | "uncoordinated";

export function canCoordinateKeyboardPreferences(): boolean {
  return Boolean(navigator.locks);
}

async function coordinatePreferences(
  host: Host,
  platform: KeyboardPreferences["platform"],
  operation: () => SaveResult,
  requireLock = false,
): Promise<SaveResult> {
  const locks = navigator.locks;
  try {
    if (!locks) return requireLock ? "uncoordinated" : operation();
    return await locks.request(preferencesFor(host, platform).key, operation);
  } catch {
    return "unavailable";
  }
}

function write(
  preferences: KeyboardPreferences,
  stored: StoredPreferences,
  forceV3 = false,
): SaveResult {
  if (stored.status === "unavailable") return "unavailable";
  const { key, store } = preferencesFor(preferences.host, preferences.platform);
  const validated = keyboardPreferencesSchema.safeParse(preferences);
  if (!validated.success) return "invalid";
  const checked = validated.data;
  const { bindings, version: _version, ...fields } = checked;
  const value =
    forceV3 ||
    bindings.length > 0 ||
    checked.optionMode !== undefined ||
    (stored.status === "ready" && stored.value.version === 3)
      ? checked
      : previousPreferencesSchema.parse({ ...fields, version: 2 });
  const raw = JSON.stringify(value);
  if (raw.length > maximumPreferencesLength) return "invalid";
  try {
    if (localPreferenceStorage.getItem(key) !== stored.raw) return "changed";
    // Commit the entire record under the same lock as the read and comparison.
    store.setState({ status: "ready", raw, value });
  } catch {
    return "unavailable";
  }
  return "saved";
}

export async function saveTerminalKeyboardCalibration(
  exit: DesktopTerminalExit,
  host: Host = "web",
  canSave: (current: KeyboardPreferences) => boolean = () => true,
): Promise<boolean> {
  const { platform } = webKeyboardHost(navigator.userAgent);
  const result = await coordinatePreferences(host, platform, () => {
    const stored = read(host, platform);
    const current = currentPreferences(host, platform, stored);
    if (!canSave(current)) return "preview-changed";
    const next =
      exit === DESKTOP_TERMINAL_EXIT
        ? current.host === "desktop" && { ...current, terminalExit: exit }
        : { ...current, terminalExit: exit };
    if (!next) return "invalid";
    const saved = write(next, stored, host === "desktop");
    return saved === "saved" && calibration(host, read(host, platform)) !== exit
      ? "unavailable"
      : saved;
  });
  return result === "saved";
}

export function readTerminalAutoCopy(host: Host): boolean {
  return autoCopyEnabled(read(host));
}

export function useTerminalAutoCopy(host: Host): boolean {
  return useStore(preferencesFor(host).store, autoCopyEnabled);
}

function optionFields(stored: StoredPreferences): Pick<KeyboardPreferences, "optionMode"> {
  if (
    stored.status !== "ready" ||
    stored.value.version !== 3 ||
    stored.value.optionMode === undefined
  )
    return {};
  return { optionMode: stored.value.optionMode };
}

/** Without a saved choice Option acts as Alt, as the terminals of the Desktop workbench send it. */
export const DEFAULT_OPTION_MODE: TerminalOptionMode = "bothAlt";

export function readTerminalOptionMode(host: Host): TerminalOptionMode {
  return optionFields(read(host)).optionMode ?? DEFAULT_OPTION_MODE;
}

export function useTerminalOptionMode(host: Host): TerminalOptionMode {
  return useStore(
    preferencesFor(host).store,
    (stored) => optionFields(stored).optionMode ?? DEFAULT_OPTION_MODE,
  );
}

export function saveTerminalOptionMode(host: Host, optionMode: TerminalOptionMode) {
  return updatePreferences(host, (current) => ({ ...current, optionMode }));
}

function overrides(stored: StoredPreferences): readonly ShortcutOverride[] {
  return stored.status === "ready" && stored.value.version === 3
    ? stored.value.bindings
    : emptyOverrides;
}

export function readShortcutOverrides(host: Host): readonly ShortcutOverride[] {
  return overrides(read(host));
}

export function useShortcutPreferenceStatus(host: Host) {
  return useStore(preferencesFor(host).store, (stored) => {
    return stored.status === "invalid" ? stored.reason : stored.status;
  });
}

function currentPreferences(
  host: Host,
  platform: KeyboardPreferences["platform"],
  stored: StoredPreferences,
): KeyboardPreferences {
  const fields = {
    version: 3 as const,
    platform,
    autoCopy: autoCopyEnabled(stored),
    bindings: [...overrides(stored)],
    ...optionFields(stored),
  };
  const terminalExit = storedTerminalExit(stored);
  return host === "desktop"
    ? { ...fields, host, ...(terminalExit !== undefined && { terminalExit }) }
    : {
        ...fields,
        host,
        ...(terminalExit !== undefined &&
          terminalExit !== DESKTOP_TERMINAL_EXIT && {
            terminalExit,
          }),
      };
}

export function readKeyboardPreferencesSnapshot(host: Host) {
  const { platform } = webKeyboardHost(navigator.userAgent);
  const stored = read(host, platform);
  return { current: currentPreferences(host, platform, stored), stored };
}

type KeyboardPreferencesSnapshot = ReturnType<typeof readKeyboardPreferencesSnapshot>;

export function applyKeyboardPreferencesBackup(
  { current, stored }: KeyboardPreferencesSnapshot,
  fields: Pick<KeyboardPreferences, "bindings" | "autoCopy" | "optionMode">,
  isPreviewCurrent: () => boolean = () => true,
): Promise<SaveResult> {
  return coordinatePreferences(
    current.host,
    current.platform,
    () => {
      if (stored.status === "invalid" || stored.status === "unavailable") return stored.status;
      if (!isPreviewCurrent()) return "preview-changed";
      const { bindings, autoCopy, optionMode } = fields;
      return write(
        { ...current, bindings, autoCopy, ...(optionMode !== undefined && { optionMode }) },
        stored,
        true,
      );
    },
    true,
  );
}

export function restoreKeyboardPreferences({
  current,
  stored,
}: KeyboardPreferencesSnapshot): Promise<SaveResult> {
  const { optionMode: _optionMode, ...rest } = current;
  return coordinatePreferences(
    current.host,
    current.platform,
    () => write({ ...rest, autoCopy: false, bindings: [] }, stored, true),
    true,
  );
}

function updatePreferences(
  host: Host,
  update: (current: KeyboardPreferences) => KeyboardPreferences,
): Promise<SaveResult> {
  const { platform } = webKeyboardHost(navigator.userAgent);
  return coordinatePreferences(host, platform, () => {
    const stored = read(host, platform);
    if (stored.status === "invalid" || stored.status === "unavailable") return stored.status;
    return write(update(currentPreferences(host, platform, stored)), stored);
  });
}

export function saveTerminalAutoCopy(host: Host, autoCopy: boolean) {
  return updatePreferences(host, (current) => ({ ...current, autoCopy }));
}

export function saveShortcutOverrides(
  host: Host,
  expected: readonly ShortcutOverride[],
  bindings: ShortcutOverride[],
  isEditorCurrent: () => boolean = () => true,
) {
  const { platform } = webKeyboardHost(navigator.userAgent);
  return coordinatePreferences(host, platform, () => {
    const stored = read(host, platform);
    if (!isEditorCurrent()) return "preview-changed";
    if (overrides(stored) !== expected) return "changed";
    if (stored.status === "invalid" || stored.status === "unavailable") return stored.status;
    return write({ ...currentPreferences(host, platform, stored), bindings }, stored);
  });
}
