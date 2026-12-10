import { createInterface } from "node:readline";

import { personalAccessTokenExpiryWarning } from "@sigo/accounts/contract";
import type { TokenLoginOutcome } from "@sigo/environment/server";

// Input and output for `sigo login --token` / `SIGO_TOKEN` (ADR-0050). The token only lives in this process's memory:
// it is never written to disk and never printed.

export type LoginCredential =
  | { kind: "device_code" }
  | { kind: "token"; token: string }
  | { kind: "stdin" }
  | { kind: "usage_error"; message: string };

/**
 * Pick how `sigo login` authenticates: `--token <value>` / `--token=<value>` first, then `--token` with no value
 * (read stdin so the token stays out of shell history), then `SIGO_TOKEN`, otherwise the Device code flow.
 */
export function readLoginCredential(
  args: readonly string[],
  environmentToken: string | undefined,
): LoginCredential {
  let explicit: LoginCredential | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (explicit) return { kind: "usage_error", message: `Unexpected argument: ${arg}` };
    if (arg.startsWith("--token=")) {
      const value = arg.slice("--token=".length);
      explicit = value ? { kind: "token", token: value } : { kind: "stdin" };
    } else if (arg === "--token") {
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith("-")) {
        explicit = { kind: "token", token: next };
        index += 1;
      } else explicit = { kind: "stdin" };
    } else return { kind: "usage_error", message: `Unknown option for sigo login: ${arg}` };
  }
  if (explicit) return explicit;
  if (environmentToken) return { kind: "token", token: environmentToken };
  return { kind: "device_code" };
}

/** Read the first line of stdin; prompts on stderr only when a person is typing into a terminal. */
export async function readTokenFromStdin(): Promise<string> {
  if (process.stdin.isTTY)
    process.stderr.write("Paste your personal access token and press Enter: ");
  const lines = createInterface({ input: process.stdin, terminal: false });
  try {
    for await (const line of lines) return line.trim();
    return "";
  } finally {
    lines.close();
  }
}

/** Errors for token-specific outcomes; returns the exit code. */
export function reportTokenFailure(
  outcome: Extract<
    TokenLoginOutcome,
    { kind: "invalid_token" } | { kind: "token_rejected" } | { kind: "rate_limited" }
  >,
): number {
  if (outcome.kind === "rate_limited")
    console.error(
      "The service is rate limiting sign-in attempts from this address after too many invalid tokens; retry in a minute.",
    );
  else if (outcome.kind === "token_rejected")
    console.error(
      "This personal access token is expired, revoked, or was not issued by this service. " +
        "Create a new token in Settings > Personal access tokens and run sigo login again.",
    );
  else
    console.error(
      outcome.reason === "malformed"
        ? "This is not a Sigo personal access token. A token starts with sigo_pat_ and is 45 characters long; copy the whole token and try again."
        : "This personal access token is mistyped (its checksum does not match). Copy the whole token again and retry.",
    );
  return 1;
}

/** Warn on stderr when the token expires within 7 days; tokens with No expiry never warn. */
export function warnTokenExpiry(expiresAt: number | null, now: number = Date.now()): void {
  const warning = personalAccessTokenExpiryWarning(expiresAt, now);
  if (!warning || expiresAt === null) return;
  const { days } = warning;
  const date = new Date(expiresAt).toISOString().slice(0, 10);
  console.error(
    `Warning: this personal access token expires in ${days} ${days === 1 ? "day" : "days"} (${date}). ` +
      "This computer stays linked, but scripts using the token will stop working. Create a new token before then.",
  );
}
