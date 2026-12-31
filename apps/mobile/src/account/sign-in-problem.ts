import { describeSignInConflict, type AccountProvider } from "@sigo/accounts/contract";

import { AccountExists } from "./account-client.ts";

export const PROVIDER_LABELS: Record<AccountProvider, string> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

/** What went wrong with one way of signing in, and what to do now. */
export function notSignedIn(provider: AccountProvider, error?: unknown): string {
  if (error instanceof AccountExists) return describeSignInConflict(error.conflict);
  return `${PROVIDER_LABELS[provider]} did not sign you in. Try again.`;
}
