import { TERMINAL_SCHEME_NAMES, type TerminalScheme } from "@sigo/design-tokens";
import { readRelayOrigin } from "@sigo/relay/contract";
import { createPersistedStore, type PersistedStore, type SyncKeyValueStorage } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";
import SQLiteStorage from "expo-sqlite/kv-store";
import { z } from "zod";

import type { TerminalView } from "../split/terminal-page-header.tsx";

const sqlite: SyncKeyValueStorage = {
  getItem: (key) => SQLiteStorage.getItemSync(key),
  setItem: (key, value) => SQLiteStorage.setItemSync(key, value),
  removeItem: (key) => SQLiteStorage.removeItemSync(key),
};

const serviceSchema = z.string().transform((raw, ctx) => {
  const service = readRelayOrigin(raw);
  if (service) return service.origin;
  ctx.addIssue({ code: "custom", message: "Invalid Service origin" });
  return z.NEVER;
});

const botPreferencesSchema = z.object({
  muted: z.array(z.string().min(1)).default([]).transform(unique).readonly(),
  pinned: z.array(z.string().min(1)).default([]).transform(unique).readonly(),
});

const pendingSchema = z.record(serviceSchema, z.array(z.string().min(1)).transform(unique));
const flagSchema = z.enum(["0", "1"]).transform((value) => value === "1");

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function decodeOptionalText(raw: string) {
  return raw === "null" ? null : raw;
}

const serviceKey = {
  name: "sigo.service",
  medium: "expo-sqlite/kv-store",
  retention: "device",
} as const;
export const serviceChoiceStore = createPersistedStore({
  key: serviceKey,
  schema: serviceSchema.nullable(),
  storage: sqlite,
  defaultValue: null,
  decode: decodeOptionalText,
  encode: (value) => value ?? "null",
  register: true,
});

const RETIRED_LAST_TERMINAL_KEY = "sigo.last-terminal-link";

const botKey = {
  name: "sigo.bots-prefs",
  medium: "expo-sqlite/kv-store",
  retention: "device",
} as const;
export const botPreferencesStore = createPersistedStore({
  key: botKey,
  schema: botPreferencesSchema,
  storage: sqlite,
  defaultValue: { muted: [], pinned: [] },
  register: true,
});

export const APPEARANCE_PREFERENCES = ["system", "light", "dark"] as const;
export type AppearancePreference = (typeof APPEARANCE_PREFERENCES)[number];

/** Device-local app appearance preference (`System` follows OS light/dark mode). */
export const appearancePreferenceStore = createPersistedStore<AppearancePreference>({
  key: { name: "sigo.appearance", medium: "expo-sqlite/kv-store", retention: "device" },
  schema: z.enum(APPEARANCE_PREFERENCES),
  storage: sqlite,
  defaultValue: "system",
  register: true,
});

/** Device-local terminal color scheme (`theme` follows active app appearance). */
export const terminalSchemeStore = createPersistedStore<TerminalScheme>({
  key: { name: "sigo.terminal-scheme", medium: "expo-sqlite/kv-store", retention: "device" },
  schema: z.enum(TERMINAL_SCHEME_NAMES),
  storage: sqlite,
  defaultValue: "theme",
  register: true,
});

export const MIN_TERMINAL_FONT_SIZE = 4;
export const MAX_TERMINAL_FONT_SIZE = 64;

export const terminalFontSizeStore = createPersistedStore({
  key: { name: "sigo.terminal-font-size", medium: "expo-sqlite/kv-store", retention: "device" },
  schema: z.int().min(MIN_TERMINAL_FONT_SIZE).max(MAX_TERMINAL_FONT_SIZE),
  storage: sqlite,
  defaultValue: 13,
  register: true,
});

const TERMINAL_VIEWS_KEPT = 100;
const terminalViewsKey = {
  name: "sigo.terminal-views",
  medium: "expo-sqlite/kv-store",
  retention: "device",
} as const;
/** The view chosen on this phone per terminal (`terminalViewKey`), oldest first; absent, the phone's default. */
export const terminalViewsStore = createPersistedStore({
  key: terminalViewsKey,
  schema: z.record(z.string().max(1024), z.enum(["chat", "terminal"])),
  storage: sqlite,
  defaultValue: {},
  register: true,
});

export const terminalViewKey = (reference: TerminalReference): string =>
  JSON.stringify([reference.environmentId, reference.coreId, reference.address]);

export const chosenTerminalView = (reference: TerminalReference): TerminalView | undefined =>
  terminalViewsStore.getState()[terminalViewKey(reference)];

/** Remembers `view` for this terminal, keeping the latest terminals' choices. */
export function chooseTerminalView(reference: TerminalReference, view: TerminalView): void {
  const key = terminalViewKey(reference);
  const kept = Object.entries(terminalViewsStore.getState()).filter(([other]) => other !== key);
  terminalViewsStore.setState(
    Object.fromEntries([...kept.slice(-(TERMINAL_VIEWS_KEPT - 1)), [key, view]]),
  );
}

const pushKey = {
  name: "sigo.push-done-only-when-away",
  medium: "expo-sqlite/kv-store",
  retention: "device",
} as const;
export const pushPreferenceStore = createPersistedStore({
  key: pushKey,
  schema: z.boolean(),
  storage: sqlite,
  defaultValue: true,
  decode: (raw) => {
    const parsed = flagSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  },
  encode: (value) => (value ? "1" : "0"),
  register: true,
});

const pendingKey = {
  name: "sigo.push-preference-pending",
  medium: "expo-sqlite/kv-store",
  retention: "device",
} as const;
export const pendingPreferenceStore = createPersistedStore({
  key: pendingKey,
  schema: pendingSchema,
  storage: sqlite,
  defaultValue: {},
  register: true,
});

const migrationStore = createPersistedStore({
  key: { name: "sigo.preferences-migrated", medium: "expo-sqlite/kv-store", retention: "device" },
  schema: z.literal(true).nullable(),
  storage: sqlite,
  defaultValue: null,
  register: true,
});

function decodeLegacyJSON(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

type LegacyStorage = Pick<typeof import("expo-secure-store"), "getItemAsync" | "deleteItemAsync">;

async function migrateLegacy<T>(
  legacy: LegacyStorage,
  key: string,
  schema: z.ZodType<T>,
  store: PersistedStore<T>,
  decode: (raw: string) => unknown = (raw) => raw,
) {
  const raw = await legacy.getItemAsync(key);
  if (sqlite.getItem(key) !== null) {
    store.rehydrate();
  } else if (raw !== null) {
    const parsed = schema.safeParse(decode(raw));
    if (parsed.success) store.setState(parsed.data);
  }
  // A failed SQLite read or write leaves the legacy value intact for a later attempt.
  if (raw !== null) await legacy.deleteItemAsync(key);
}

async function deleteRetiredLegacy(legacy: LegacyStorage, key: string): Promise<void> {
  const raw = await legacy.getItemAsync(key);
  if (raw !== null) await legacy.deleteItemAsync(key);
}

function clearRetiredLastTerminalFromSqlite(): void {
  try {
    if (sqlite.getItem(RETIRED_LAST_TERMINAL_KEY) !== null) {
      sqlite.removeItem(RETIRED_LAST_TERMINAL_KEY);
    }
  } catch {
    // Non-fatal cleanup for retired preference key; startup never reads or restores it.
  }
}

let migration: Promise<void> | undefined;

/** Upgrade the four active non-secret keys and clean up the retired last-terminal key. Failures are isolated and retried on the next launch. */
export function migrateMobilePreferences(): Promise<void> {
  clearRetiredLastTerminalFromSqlite();
  if (migrationStore.getState()) return Promise.resolve();
  migration ??= import("expo-secure-store")
    .then(async (legacy) => {
      const results = await Promise.allSettled([
        migrateLegacy(legacy, serviceKey.name, serviceSchema, serviceChoiceStore),
        deleteRetiredLegacy(legacy, RETIRED_LAST_TERMINAL_KEY),
        migrateLegacy(
          legacy,
          botKey.name,
          botPreferencesSchema,
          botPreferencesStore,
          decodeLegacyJSON,
        ),
        migrateLegacy(legacy, pushKey.name, flagSchema, pushPreferenceStore),
        migrateLegacy(
          legacy,
          pendingKey.name,
          pendingSchema,
          pendingPreferenceStore,
          decodeLegacyJSON,
        ),
      ]);
      if (results.every((result) => result.status === "fulfilled")) migrationStore.setState(true);
    })
    .catch(() => undefined)
    .finally(() => {
      migration = undefined;
    });
  return migration;
}
