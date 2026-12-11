import { createInterface } from "node:readline";

import {
  formatUserCode,
  personalAccessTokenExpiryWarning,
  type DeviceCode,
} from "@sigo/accounts/contract";
import {
  environmentName,
  loadAccountLink,
  loginEnvironment,
  loginEnvironmentWithToken,
  unlinkEnvironmentFromAccount,
  type LoginOutcome,
  type TokenLoginOutcome,
} from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";

import type { CliContext } from "./context.ts";
import { CliFailure, type CliOutputWriter } from "./output.ts";
import { confirmChange } from "./prompt.ts";

function showDeviceCode(output: CliOutputWriter, code: DeviceCode, action: string): void {
  output.progress(
    `Open the URL below on your phone or browser and confirm Device code ${formatUserCode(code.user_code)}${action}:\n` +
      `${code.verification_uri_complete}\nWaiting for confirmation... (expires in ${Math.round(code.expires_in / 60)} min)`,
  );
}

function warnTokenExpiry(output: CliOutputWriter, expiresAt: number | null): void {
  const warning = personalAccessTokenExpiryWarning(expiresAt, Date.now());
  if (!warning || expiresAt === null) return;
  const { days } = warning;
  const date = new Date(expiresAt).toISOString().slice(0, 10);
  output.progress(
    `Warning: this personal access token expires in ${days} ${days === 1 ? "day" : "days"} (${date}). ` +
      "This computer stays linked, but scripts using the token will stop working. Create a new token before then.",
  );
}

async function tokenFromStdin(output: CliOutputWriter): Promise<string> {
  if (process.stdin.isTTY) output.progress("Paste your personal access token and press Enter:");
  const lines = createInterface({ input: process.stdin, terminal: false });
  try {
    for await (const line of lines) return line.trim();
    return "";
  } finally {
    lines.close();
  }
}

async function reportLogin(
  output: CliOutputWriter,
  outcome: LoginOutcome | TokenLoginOutcome,
): Promise<void> {
  const retry = "sigo login";
  switch (outcome.kind) {
    case "linked":
      if ("tokenExpiresAt" in outcome) warnTokenExpiry(output, outcome.tokenExpiresAt);
      await output.result(
        { type: "login", account: outcome.account },
        `This computer is linked to account ${outcome.account.name} (${outcome.account.email}). Run sigo status to check the link.`,
      );
      return;
    case "denied":
      throw new CliFailure(
        "failed",
        "Sign-in was denied. This computer was not linked to an account.",
        retry,
      );
    case "expired":
      throw new CliFailure("failed", "Device code expired.", retry);
    case "quota_reached":
      throw new CliFailure(
        "failed",
        `Account ${outcome.account.name} has reached its computer limit (${outcome.quota} / ${outcome.quota}). This computer was not linked. Phones and browsers do not count toward the limit.`,
        "Remove a computer from My computers, then run sigo login",
      );
    case "environment_taken":
      if (outcome.reason === "key_changed")
        throw new CliFailure(
          "failed",
          `Account ${outcome.account.name} still has an old record of this computer with a different key.`,
          "Remove it from My computers, then run sigo login",
        );
      throw new CliFailure(
        "account_mismatch",
        `This computer is already linked to another account and was not moved to ${outcome.account.name}.`,
        "sigo unlink",
      );
    case "rate_limited":
      throw new CliFailure(
        "failed",
        "The service is rate limiting sign-in attempts from this address after too many invalid tokens; retry in a minute.",
        retry,
      );
    case "token_rejected":
      throw new CliFailure(
        "sign_in_required",
        "This personal access token is expired, revoked, or was not issued by this service. Create a new token in Settings > Personal access tokens.",
        "sigo login --token",
      );
    case "invalid_token":
      throw new CliFailure(
        "failed",
        outcome.reason === "malformed"
          ? "This is not a Sigo personal access token. A token starts with sigo_pat_ and is 45 characters long; copy the whole token and try again."
          : "This personal access token is mistyped (its checksum does not match). Copy the whole token again and retry.",
        "sigo login --token",
      );
  }
}

export async function login(
  context: CliContext,
  { token, tokenStdin }: { token: string | undefined; tokenStdin: boolean },
): Promise<void> {
  const { stateDirectory, output } = context;
  if (token !== undefined && tokenStdin)
    throw new CliFailure("usage", "Pass --token only once.", "sigo login --help");
  const credential = tokenStdin ? await tokenFromStdin(output) : (token ?? process.env.SIGO_TOKEN);
  if (tokenStdin && !credential)
    throw new CliFailure(
      "usage",
      "No token on stdin. Pipe a personal access token into sigo login --token.",
      "sigo login --token",
    );
  const service = readRelayOrigin(process.env.SIGO_SERVICE_ORIGIN);
  if (!service)
    throw new CliFailure(
      "usage",
      "Set SIGO_SERVICE_ORIGIN to the Sigo service origin.",
      "sigo login --help",
    );
  const name = environmentName();
  const outcome = await (
    credential
      ? loginEnvironmentWithToken({ service, token: credential, stateDirectory, name })
      : loginEnvironment({
          service,
          stateDirectory,
          name,
          onCode: (code) => showDeviceCode(output, code, ""),
        })
  ).catch(() => {
    throw new CliFailure(
      "failed",
      "Could not link this computer. Check that the Service is reachable.",
      "sigo login",
    );
  });
  await reportLogin(output, outcome);
}

export async function unlink(context: CliContext, { yes }: { yes: boolean }): Promise<void> {
  const { stateDirectory, output } = context;
  const link = loadAccountLink(stateDirectory);
  if (link && !link.unlinkedAt)
    await confirmChange(yes, "Unlink this computer from its account?", "sigo unlink");

  const outcome = await unlinkEnvironmentFromAccount({
    stateDirectory,
    onCode: (code) => showDeviceCode(output, code, " to unlink this computer"),
  }).catch(() => {
    throw new CliFailure(
      "failed",
      "Could not confirm this computer's account link.",
      "sigo status",
    );
  });
  switch (outcome.kind) {
    case "unlinked":
      await output.result(
        { type: "unlink" },
        "This computer is unlinked. Run sigo devices to manage trusted devices.",
      );
      return;
    case "wrong_account":
      throw new CliFailure(
        "account_mismatch",
        "Sign in with the account linked to this computer and run sigo unlink again.",
        "sigo unlink",
      );
    case "link_changed":
      throw new CliFailure(
        "failed",
        "This computer's account link changed. Run sigo unlink again to confirm the new link.",
        "sigo unlink",
      );
    case "denied":
      throw new CliFailure("failed", "Unlinking was denied.", "sigo unlink");
    case "expired":
      throw new CliFailure("failed", "Device code expired.", "sigo unlink");
  }
}
