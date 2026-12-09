import { readRelayOrigin } from "@sigo/relay/contract";
import { createPersistedStore, type PersistedStore, type SyncKeyValueStorage } from "@sigo/state";
import { type AccessScopeCleanup } from "@sigo/state";
import SQLiteStorage from "expo-sqlite/kv-store";
import { z } from "zod";

import { openTerminalLink } from "../terminal-link.ts";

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

const terminalLinkSchema = z.string().transform((raw, ctx) => {
  try {
    const url = new URL(raw.trim());
    const link = openTerminalLink(raw, readRelayOrigin(url.searchParams.get("service")));
    if (link) return link.href;
  } catch {
    // Invalid URL.
  }
  ctx.addIssue({ code: "custom", message: "Invalid terminal link" });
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

const linkKey = {
  name: "sigo.last-terminal-link",
  medium: "expo-sqlite/kv-store",
  retention: "device",
} as const;
export const lastTerminalStore = createPersistedStore({
  key: linkKey,
  schema: terminalLinkSchema.nullable(),
  storage: sqlite,
  defaultValue: null,
  decode: decodeOptionalText,
  encode: (value) => value ?? "null",
  register: true,
});

export function lastTerminalInScope(scope: AccessScopeCleanup): string | undefined {
  const service = new URL(scope.origin);
  const matches = (value: string | null) => {
    const link = value && openTerminalLink(value, service);
    return link && (scope.kind === "service" || link.environmentId === scope.environmentId)
      ? link.environmentId
      : undefined;
  };
  return matches(lastTerminalStore.getState()) ?? matches(sqlite.getItem(linkKey.name));
}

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

let migration: Promise<void> | undefined;

/** Upgrade only these five non-secret keys. Failures are isolated and retried on the next launch. */
export function migrateMobilePreferences(): Promise<void> {
  if (migrationStore.getState()) return Promise.resolve();
  migration ??= import("expo-secure-store")
    .then(async (legacy) => {
      const results = await Promise.allSettled([
        migrateLegacy(legacy, serviceKey.name, serviceSchema, serviceChoiceStore),
        migrateLegacy(legacy, linkKey.name, terminalLinkSchema, lastTerminalStore),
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
