import type { AccountProvider } from "@sigo/accounts/contract";
import { z } from "zod";

const LAST_USED_PROVIDER_KEY_PREFIX = "sigo:last-used-provider:";

export const lastUsedProviderSchema = z.enum(["github", "google"]);
export type LastUsedProvider = z.infer<typeof lastUsedProviderSchema>;

function storageKey(service: URL | string): string | undefined {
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
  if (!origin || origin === "null") return undefined;
  return LAST_USED_PROVIDER_KEY_PREFIX + origin;
}

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    // Reading window.localStorage itself throws SecurityError in restricted browsing contexts.
    return undefined;
  }
}

/** Read the last OAuth provider clicked on `/login` for this Service origin; returns undefined when absent, invalid, or storage is unavailable. */
export function readLastUsedProvider(service: URL | string): LastUsedProvider | undefined {
  const key = storageKey(service);
  if (!key) return undefined;
  const storage = browserStorage();
  if (!storage) return undefined;
  try {
    const parsed = lastUsedProviderSchema.safeParse(storage.getItem(key));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Browser storage may throw in private browsing or restricted contexts; degrade without a badge.
    return undefined;
  }
}

/** Record the clicked OAuth provider locally per Service origin (never uploaded to the service). */
export function saveLastUsedProvider(service: URL | string, provider: AccountProvider): void {
  const key = storageKey(service);
  if (!key) return;
  const storage = browserStorage();
  if (!storage) return;
  const parsed = lastUsedProviderSchema.safeParse(provider);
  try {
    if (!parsed.success) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, parsed.data);
  } catch {
    // Browser storage may throw in private browsing or when quota is exceeded; sign-in still proceeds.
  }
}
