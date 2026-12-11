import { setTimeout as delay } from "node:timers/promises";

import { AccountRequestError } from "@sigo/accounts/client";
import { readAccountLinkSnapshot, readAccountLinkStatus } from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";

import { accountApi, accountService, readAccountCredential } from "./account-session.ts";
import type { CliContext } from "./context.ts";
import type { DoctorCheck } from "./contract.ts";
import type { AccountCredential } from "./credential-store.ts";
import { fail, pass, skip } from "./doctor-check.ts";

const timeoutMs = 1800;

type LinkSnapshot = ReturnType<typeof readAccountLinkSnapshot>;

async function account(
  context: CliContext,
  service: URL | undefined,
  offline: boolean,
): Promise<{ check: DoctorCheck; accountId?: string }> {
  if (!service)
    return {
      check: fail(
        "account",
        "invalid_service",
        "Set SIGO_SERVICE_ORIGIN to a valid Service origin.",
        "sigo login --help",
      ),
    };
  const cancel = new AbortController();
  const deadline = { timedOut: true };
  try {
    const result = await Promise.race([
      readAccountCredential(context, service),
      delay(timeoutMs, deadline, { signal: cancel.signal }),
    ]);
    if ("timedOut" in result)
      return {
        check: fail(
          "account",
          "credential_timeout",
          "The credential store did not respond. Unlock your keychain and retry.",
          "sigo doctor",
        ),
      };
    const { credential, source } = result;
    if (!credential)
      return {
        check: fail(
          "account",
          "signed_out",
          "No Sigo account credential is available.",
          "sigo login",
        ),
      };
    if (offline)
      return {
        check: skip(
          "account",
          "offline",
          "A credential is available locally. Its session was not verified.",
          "sigo doctor",
        ),
      };

    return verifyAccount(service, credential, source);
  } catch {
    const check =
      process.env.SIGO_TOKEN !== undefined
        ? fail(
            "account",
            "invalid_token",
            "SIGO_TOKEN is invalid. Replace it or remove it from your shell to use a stored credential.",
            "env -u SIGO_TOKEN sigo login",
          )
        : fail(
            "account",
            "credential_unavailable",
            "Could not read the account credential. Unlock your keychain or check access to the private credential file.",
            "sigo whoami",
          );
    return { check };
  } finally {
    cancel.abort();
  }
}

async function verifyAccount(
  service: URL,
  credential: AccountCredential,
  source: "environment" | "stored",
): Promise<{ check: DoctorCheck; accountId?: string }> {
  try {
    const session = await accountApi(service, credential).readSession(
      AbortSignal.timeout(timeoutMs),
    );
    if (session)
      return {
        check: pass("account", "signed_in", "The Service accepted the Sigo account credential."),
        accountId: session.user.id,
      };
    const next = source === "environment" ? "env -u SIGO_TOKEN sigo login" : "sigo login";
    return {
      check: fail(
        "account",
        "session_expired",
        "The Service rejected the account credential. Replace an expired token or sign in again.",
        next,
      ),
    };
  } catch (error) {
    if (error instanceof AccountRequestError && error.status === 429)
      return {
        check: fail(
          "account",
          "rate_limited",
          "The Service rate limited the account check. Wait a minute and retry.",
          "sigo doctor",
        ),
      };
    return {
      check: fail(
        "account",
        "service_unreachable",
        "Could not verify the account with the Service. Check your connection and Service configuration.",
        "sigo whoami",
      ),
    };
  }
}

async function link(
  saved: LinkSnapshot,
  service: URL | undefined,
  offline: boolean,
  identity: Promise<{ accountId?: string }>,
): Promise<DoctorCheck> {
  const retryLink = "sigo computer link";
  if (!saved)
    return fail("link", "not_linked", "This computer has no saved account link.", retryLink);
  if (saved.link.unlinkedAt)
    return fail("link", "unlinked", "This computer was unlinked from its account.", retryLink);

  const linkedService = readRelayOrigin(saved.link.service);
  if (!linkedService)
    return fail(
      "link",
      "invalid_link",
      "This computer's saved link has an invalid Service origin.",
      "sigo status",
    );
  if (service && service.origin !== linkedService.origin)
    return fail(
      "link",
      "service_mismatch",
      "This computer is linked to a different Service. Use the linked Service to sign in.",
      "sigo login",
    );
  if (offline)
    return skip(
      "link",
      "offline",
      "An account link is saved locally. Its current state was not verified.",
      "sigo doctor",
    );
  if (!saved.environmentId)
    return fail(
      "link",
      "missing_environment_identity",
      "The saved account link is missing this computer's identity.",
      retryLink,
    );

  const signal = AbortSignal.timeout(timeoutMs);
  const [status, { accountId }] = await Promise.all([
    readAccountLinkStatus(
      { ...saved.link, service: linkedService.origin },
      saved.environmentId,
      signal,
    ).catch(() => undefined),
    identity,
  ]);
  if (!status)
    return fail(
      "link",
      "link_unverified",
      "Could not verify this computer's account link. Check your connection to the linked Service.",
      "sigo doctor",
    );
  if (!status.linked)
    return fail(
      "link",
      "unlinked",
      "The Service no longer recognizes this computer's account link.",
      retryLink,
    );
  if (status.active === false)
    return fail(
      "link",
      "unlink_pending",
      "The Service is still removing this computer's account link. Wait for it to finish before linking again.",
      "sigo doctor",
    );
  if (accountId && accountId !== saved.link.accountId)
    return fail(
      "link",
      "account_mismatch",
      "The CLI and this computer use different accounts. Sign in with the linked account.",
      "env -u SIGO_TOKEN sigo login",
    );
  return pass("link", "linked", "The Service confirmed this computer's account link.");
}

export async function accountChecks(
  context: CliContext,
  offline: boolean,
): Promise<[DoctorCheck, DoctorCheck]> {
  let service: URL | undefined;
  try {
    service = accountService();
  } catch {
    // Report a configuration error for account checks without blocking local diagnostics.
  }

  const identity = account(context, service, offline);
  const linked = Promise.resolve()
    .then(() => link(readAccountLinkSnapshot(context.stateDirectory), service, offline, identity))
    .catch(() =>
      fail(
        "link",
        "link_unreadable",
        "Could not read this computer's account link. Check access to the state directory and retry.",
        "sigo doctor",
      ),
    );
  const [{ check }, linkCheck] = await Promise.all([identity, linked]);
  return [check, linkCheck];
}
