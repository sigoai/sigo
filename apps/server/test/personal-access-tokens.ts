// Seam 1 fixture for personal access tokens (ADR-0048): management calls over HTTP and an OAuth-created account to own them.
import assert from "node:assert/strict";

import { accountSessionSchema, createdPersonalAccessTokenSchema } from "@sigo/accounts/contract";

import { fakeGitHub } from "./fake-github.ts";
import { startService, type ServiceOptions, type TestService } from "./service.ts";
import { signInOnWeb } from "./web-sign-in.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const TOKEN_PATH = "/api/auth/personal-access-token";

export function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

export function createToken(service: TestService, credential: string, body: unknown) {
  return service.fetch(`${TOKEN_PATH}/create`, {
    method: "POST",
    headers: { ...bearer(credential), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function listTokens(service: TestService, credential: string) {
  return service.fetch(`${TOKEN_PATH}/list`, { headers: bearer(credential) });
}

export function revokeToken(service: TestService, credential: string, id: string) {
  return service.fetch(`${TOKEN_PATH}/revoke`, {
    method: "POST",
    headers: { ...bearer(credential), "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
}

/** Creates a token with an interactive session and asserts success. */
export async function created(service: TestService, session: string, body: unknown) {
  const response = await createToken(service, session, body);
  assert.equal(response.status, 200, await response.clone().text());
  return createdPersonalAccessTokenSchema.parse(await response.json());
}

export function environments(service: TestService, credential: string, ip?: string) {
  return service.fetch("/v1/account/environments", {
    headers: bearer(credential),
    ...(ip === undefined ? {} : { ip }),
  });
}

export function getSession(service: TestService, credential: string, ip?: string) {
  return service.fetch("/api/auth/get-session", {
    headers: bearer(credential),
    ...(ip === undefined ? {} : { ip }),
  });
}

/** Starts a Service and signs in through fake GitHub OAuth; returns the Web Bearer session and its account id. */
export async function signedIn(options: ServiceOptions = {}) {
  const github = fakeGitHub();
  const service = await startService({ ...options, outbound: github.outbound });
  const session = await signInOnWeb(service, github);
  const account = accountSessionSchema.parse(await (await getSession(service, session)).json());
  assert.ok(account);
  return { service, session, accountId: account.user.id };
}
