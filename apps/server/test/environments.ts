// Test fixture for environment identity: generates an environment key matching Host daemon's relay_identity and signs EnvironmentLink proof-of-possession.
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";

import type { ReportedEnvironmentOrigin } from "@sigo/relay/contract";

import type { TestAccount } from "./accounts.ts";
import type { TestService } from "./service.ts";

export interface TestEnvironment {
  id: string;
  publicKey: string;
  signingKey: KeyObject;
  origin: ReportedEnvironmentOrigin;
}

export async function readLinkTag(
  service: TestService,
  account: TestAccount,
  environmentId: string,
) {
  const response = await service.fetch("/v1/environment-link", {
    method: "POST",
    body: JSON.stringify({ environmentId, accountId: account.accountId }),
  });
  const tag = response.headers.get("ETag");
  if (response.status !== 200 || !tag) throw new Error("Expected the linked computer's ETag.");
  return tag;
}

/** Environment identity: ECDSA P-256, raw public key (65-byte uncompressed point) in base64url, matching Host daemon's relay_identity. */
export function createEnvironment(): TestEnvironment {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from(jwk.y ?? "", "base64url"),
  ]);
  return {
    id: randomUUID(),
    publicKey: raw.toString("base64url"),
    signingKey: privateKey,
    origin: { kind: "installed", hostKey: randomBytes(32).toString("base64url") },
  };
}

/** Proof of possession: environment private key signs `Sigo environment link v2\0<service origin>\0<account id>\0<environment id>\0<origin fields>` (P1363). */
export function prove(
  environment: TestEnvironment,
  accountId: string,
  environmentId?: string,
  serviceOrigin = "https://service.test",
) {
  const { origin } = environment;
  const label = origin.kind === "development" ? `\0${origin.label}` : "";
  return signAs(
    environment,
    `Sigo environment link v2\0${serviceOrigin}\0${accountId}\0${environmentId ?? environment.id}\0${origin.kind}\0${origin.hostKey}${label}`,
  );
}

export function signAs(environment: TestEnvironment, message: string) {
  return sign("sha256", Buffer.from(message), {
    key: environment.signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
}

/** Send a request the way a Host daemon does: signed with the environment key, without an Account credential. */
export function signedRequest(
  service: TestService,
  signer: TestEnvironment,
  method: "GET" | "PUT",
  path: string,
  body = "",
) {
  const timestamp = Date.now();
  const digest = createHash("sha256").update(body).digest("base64url");
  const signature = signAs(
    signer,
    `Sigo environment request v1\0${method}\0${path}\0${timestamp}\0${digest}`,
  );
  return service.fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Sigo-Environment ${timestamp}.${signature}`,
    },
    ...(body && { body }),
  });
}

/** Report an origin the way an upgraded Host daemon does. */
export function reportOrigin(
  service: TestService,
  environment: TestEnvironment,
  accountId: string,
  origin: unknown = environment.origin,
  signer: TestEnvironment = environment,
) {
  return signedRequest(
    service,
    signer,
    "PUT",
    `/v1/account/environments/${environment.id}/origin`,
    JSON.stringify({ accountId, origin }),
  );
}

/** Register an EnvironmentLink using an account session (Host daemon's POST); returns status code and response body. */
export async function link(
  service: TestService,
  account: TestAccount,
  environment: TestEnvironment,
  name = "vps-tokyo",
  proof?: string,
  replaces?: string,
) {
  const response = await service.fetch("/v1/account/environments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      environmentId: environment.id,
      publicKey: environment.publicKey,
      name,
      proof: proof ?? prove(environment, account.accountId, undefined, service.origin.origin),
      origin: environment.origin,
      ...(replaces !== undefined && { replaces }),
    }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

export async function unlink(service: TestService, account: TestAccount, environmentId: string) {
  return service.fetch(`/v1/account/environments/${environmentId}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "If-Match": await readLinkTag(service, account, environmentId),
    },
  });
}
