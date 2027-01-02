import type { AccountProvider } from "@sigo/accounts/contract";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

export const LAST_USED_PROVIDER_STORAGE_KEY = "sigo:last-used-provider";

export const lastUsedProviderSchema = z.enum(["github", "google", "lark"]);
export type LastUsedProvider = z.infer<typeof lastUsedProviderSchema>;

const lastUsedProvidersSchema = z.record(z.string(), lastUsedProviderSchema);

const lastUsedProviderStore = createPersistedStore({
  key: { name: "sigo:last-used-provider", medium: "localStorage", retention: "device" },
  schema: lastUsedProvidersSchema,
  storage: localPreferenceStorage,
  defaultValue: {},
  register: true,
});

function normalizeServiceOrigin(service: URL | string): string | undefined {
  let origin: string;
  if (service instanceof URL) {
    origin = service.origin;
  } else {
    try {
      origin = new URL(service).origin;
    } catch {
      return undefined;
    }
  }
  return origin && origin !== "null" ? origin : undefined;
}

/** Reload the persisted provider map from browser storage (used in tests after mutating `localStorage` directly). */
export function rehydrateLastUsedProviders(): void {
  lastUsedProviderStore.rehydrate();
}

/** Reactive selector for the last OAuth provider clicked on `/login` for this Service origin. */
export function useLastUsedProvider(service: URL | string): LastUsedProvider | undefined {
  const origin = normalizeServiceOrigin(service);
  return useStore(lastUsedProviderStore, (entries) => (origin ? entries[origin] : undefined));
}

/** Read the last OAuth provider clicked on `/login` for this Service origin; returns undefined when absent, invalid, or storage is unavailable. */
export function readLastUsedProvider(service: URL | string): LastUsedProvider | undefined {
  const origin = normalizeServiceOrigin(service);
  if (!origin) return undefined;
  return lastUsedProviderStore.getState()[origin];
}

/** Record the clicked OAuth provider locally per Service origin (never uploaded to the service). */
export function saveLastUsedProvider(
  service: URL | string,
  provider: AccountProvider | "lark",
): void {
  const origin = normalizeServiceOrigin(service);
  if (!origin) return;
  const parsed = lastUsedProviderSchema.safeParse(provider);
  try {
    lastUsedProviderStore.rehydrate();
    const current = lastUsedProviderStore.getState();
    const next = { ...current };
    if (!parsed.success) {
      if (!(origin in next)) return;
      delete next[origin];
    } else {
      next[origin] = parsed.data;
    }
    lastUsedProviderStore.setState(next);
  } catch {
    // Browser storage may throw in private browsing or when quota is exceeded; sign-in still proceeds.
  }
}
