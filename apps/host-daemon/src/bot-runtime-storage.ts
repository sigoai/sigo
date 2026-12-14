import { BOT_MIGRATIONS } from "@sigo/bots/server";
import { CONNECTOR_MIGRATIONS } from "@sigo/connectors/server";
import {
  listedModelProviderIdSchema,
  type ListedModelProviderId,
} from "@sigo/model-access/contract";
import { MODEL_ACCESS_MIGRATIONS } from "@sigo/model-access/server";
import { ROUTINE_MIGRATIONS } from "@sigo/routines/server";
import { SKILL_MIGRATIONS } from "@sigo/skills/server";
import {
  openNodeSqliteStore,
  runNamespaceMigrations,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { z } from "zod";

export const BOT_RUNTIME_MIGRATIONS: readonly NamespaceMigrationSet[] = [
  BOT_MIGRATIONS,
  SKILL_MIGRATIONS,
  CONNECTOR_MIGRATIONS,
  MODEL_ACCESS_MIGRATIONS,
  ROUTINE_MIGRATIONS,
];

/** Storage fingerprint over the Bot runtime namespace migrations for startup health checks. */
export function checkBotRuntimeStorage(open: typeof openNodeSqliteStore): string {
  const store = open(":memory:");
  try {
    runNamespaceMigrations(store, BOT_RUNTIME_MIGRATIONS);
    return JSON.stringify(BOT_RUNTIME_MIGRATIONS);
  } finally {
    store.close();
  }
}

const providerBaseUrlsEnvSchema = z.partialRecord(listedModelProviderIdSchema, z.string().url());

function isLoopbackOverrideUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    // Malformed override URLs fail closed so production traffic cannot be redirected.
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/**
 * Read loopback-only provider base URL overrides for automated tests.
 * Ignored outside explicit test mode, in managed/packaged daemons, or if any URL is non-loopback.
 */
export function readProviderBaseUrlOverrides(
  env: NodeJS.ProcessEnv,
): Partial<Record<ListedModelProviderId, string>> | undefined {
  if (env.SIGO_DAEMON_MANAGED === "1" || env.SIGO_PACKAGED === "1") return undefined;
  const testMode = env.SIGO_TEST_MODE === "1" || env.NODE_ENV === "test";
  if (!testMode) return undefined;
  const raw = env.SIGO_MODEL_PROVIDER_BASE_URLS;
  if (!raw) return undefined;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    // Ignore malformed JSON in the test-only override env var instead of crashing daemon boot.
    return undefined;
  }
  const parsed = providerBaseUrlsEnvSchema.safeParse(parsedJson);
  if (!parsed.success) return undefined;
  for (const url of Object.values(parsed.data)) {
    if (url !== undefined && !isLoopbackOverrideUrl(url)) return undefined;
  }
  return parsed.data;
}
