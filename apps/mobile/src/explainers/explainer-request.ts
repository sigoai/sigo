import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";

import { readBearer } from "../account/account-client.ts";
import { clearMobileService, mobileAccess } from "../security/access-scopes.ts";

export const explainerAccountScope = "@account:explainers";

export interface MobileExplainerAccess {
  service: URL;
  accountId: string;
  bearerHash: string;
}

export async function mobileExplainerBearer({ service, bearerHash }: MobileExplainerAccess) {
  const bearer = await readBearer(service);
  if (!bearer || bytesToHex(sha256(new TextEncoder().encode(bearer))) !== bearerHash)
    throw new Error("Sign in to use Explainers.");
  return bearer;
}

export async function mobileExplainerRequest(
  access: MobileExplainerAccess,
  path: string,
  options: { signal?: AbortSignal | undefined; payload?: unknown } = {},
): Promise<Response> {
  const { service } = access;
  const lease = mobileAccess.lease({
    origin: service.origin,
    environmentId: explainerAccountScope,
  });
  const { payload } = options;
  const signal = AbortSignal.any([
    lease.signal,
    AbortSignal.timeout(8_000),
    ...(options.signal ? [options.signal] : []),
  ]);
  signal.throwIfAborted();
  const bearer = await mobileExplainerBearer(access);
  signal.throwIfAborted();
  const response = await fetch(new URL(path, service).href, {
    method: payload === undefined ? "GET" : "POST",
    headers: {
      Origin: MOBILE_APP_ORIGIN,
      Authorization: `Bearer ${bearer}`,
      ...(payload !== undefined && { "Content-Type": "application/json" }),
    },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
    redirect: "error",
    signal,
  });
  if ((await readBearer(service)) !== bearer) throw new Error("Sign in to use Explainers.");
  signal.throwIfAborted();
  if (response.status === 401) void clearMobileService(service.origin).catch(() => undefined);
  return response;
}
