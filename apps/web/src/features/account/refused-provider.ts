import { accountProviderSchema, type AccountProvider } from "@sigo/accounts/contract";

// A provider that an existing account refused (ADR-0130). The person now signs in the way that account knows, and is
// then asked once whether to add the refused provider. Kept for this tab only.

const KEY = "sigo-refused-provider:";

export function saveRefusedProvider(service: URL, provider: AccountProvider): void {
  try {
    sessionStorage.setItem(KEY + service.origin, provider);
  } catch {
    // Storage disabled: Settings > Sign-in methods still adds the provider.
  }
}

export function readRefusedProvider(service: URL): AccountProvider | undefined {
  try {
    return accountProviderSchema.safeParse(sessionStorage.getItem(KEY + service.origin)).data;
  } catch {
    // Storage disabled: nothing was saved.
    return undefined;
  }
}

export function clearRefusedProvider(service: URL): void {
  try {
    sessionStorage.removeItem(KEY + service.origin);
  } catch {
    // Storage disabled: nothing was saved.
  }
}
