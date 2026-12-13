import { existsSync } from "node:fs";
import { join } from "node:path";

import { AccountApi, AccountRequestError } from "@sigo/accounts/client";
import { parsePersonalAccessToken } from "@sigo/accounts/contract";
import { loadAccountLink } from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";

import type { CliContext } from "./context.ts";
import { accountCredentialStore, type AccountCredential } from "./credential-store.ts";
import { CliFailure } from "./output.ts";

export function accountService() {
  const service = readRelayOrigin(process.env.SIGO_SERVICE_ORIGIN ?? "https://api.sigo.sh");
  if (!service)
    throw new CliFailure(
      "usage",
      "SIGO_SERVICE_ORIGIN must be a Service origin.",
      "sigo login --help",
    );
  return service;
}

export function personalToken(bearer: string): AccountCredential {
  const parsed = parsePersonalAccessToken(bearer);
  if (!parsed.ok)
    throw new CliFailure(
      "failed",
      parsed.error === "malformed"
        ? "This is not a Sigo personal access token. Copy the complete token."
        : "This personal access token is mistyped (its checksum does not match).",
      "sigo login --help",
    );
  return { kind: "personal_access_token", bearer };
}

export function accountApi(service: URL, credential: AccountCredential) {
  return new AccountApi(service, { bearer: () => credential.bearer, redirect: "error" });
}

export async function accountIdentity(api: AccountApi, credential: AccountCredential) {
  const session = await api.readSession().catch((error: unknown) => {
    if (error instanceof AccountRequestError && error.status === 429) {
      throw new CliFailure(
        "failed",
        "The Service is rate limiting sign-in attempts. Retry in a minute.",
        "sigo whoami",
      );
    }
    throw new CliFailure(
      "failed",
      "Could not verify the account. Check that the Service is reachable.",
      "sigo whoami",
    );
  });
  if (!session)
    throw new CliFailure(
      "sign_in_required",
      credential.kind === "personal_access_token"
        ? "This personal access token is expired, revoked, or was not issued by this Service. Create a new token in Settings."
        : "Your account session expired. Sign in again.",
      "sigo login",
    );
  const { id, name, email } = session.user;
  return { id, name, email };
}

function localAccountLink(context: CliContext) {
  if (!existsSync(join(context.stateDirectory, "environment.sqlite"))) return;
  const link = loadAccountLink(context.stateDirectory);
  if (link && !link.unlinkedAt) return link;
}

export function checkLocalAccount(context: CliContext, service: URL, accountId: string) {
  const link = localAccountLink(context);
  if (link && (link.service !== service.origin || link.accountId !== accountId))
    throw new CliFailure(
      "account_mismatch",
      "This Computer is linked to a different account or Service. To keep that link, sign in with its account. To change it, unlink the current account first.",
      "sigo unlink",
    );
  return link;
}

export async function stored<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof CliFailure) throw error;
    throw new CliFailure(
      "failed",
      "Could not access the account credential store. Check your keychain and state directory permissions.",
      "sigo whoami",
    );
  }
}

export async function resolveAccount(context: CliContext, { local = false } = {}) {
  const service = accountService();
  const { credential, source } = await readAccountCredential(context, service);
  if (!credential)
    throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
  const api = accountApi(service, credential);
  const account = await accountIdentity(api, credential);
  if (local) checkLocalAccount(context, service, account.id);
  return { service, credential, api, account, source } as const;
}

export async function readAccountCredential(context: CliContext, service: URL) {
  const environment = process.env.SIGO_TOKEN;
  if (environment !== undefined) {
    return { credential: personalToken(environment), source: "environment" } as const;
  }
  const credential = await stored(async () =>
    (await accountCredentialStore(context, service)).read(),
  );
  return { credential, source: "stored" } as const;
}
