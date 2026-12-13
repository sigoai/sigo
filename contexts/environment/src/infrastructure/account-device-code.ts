import {
  ACCOUNT_AUTH_PATH,
  DEVICE_CLIENT_ID,
  DEVICE_GRANT_TYPE,
  deviceCodeSchema,
  deviceTokenErrorSchema,
  deviceTokenSchema,
  type DeviceCode,
} from "@sigo/accounts/contract";

import { LoginServiceError, readJson, request } from "./account-http.ts";

export interface DeviceConfirmation {
  stateDirectory: string;
  /** Called once when the short code is received so the caller can display it to the user. */
  onCode: (code: DeviceCode) => void;
  signal?: AbortSignal;
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

async function requestCode(service: URL, signal?: AbortSignal) {
  const response = await request(service, ACCOUNT_AUTH_PATH + "/device/code", {
    body: JSON.stringify({ client_id: DEVICE_CLIENT_ID }),
    signal,
  });
  const code = deviceCodeSchema.safeParse(await readJson(response));
  if (!response.ok || !code.success) throw new LoginServiceError("Device code unavailable.");
  return code.data;
}

/**
 * Parse `Retry-After` / `X-Retry-After` from a rate-limited (429) response in milliseconds.
 * better-auth only returns `X-Retry-After` in seconds; standard `Retry-After` may also be an HTTP date. Returns undefined if unparseable.
 */
function retryAfterMs(headers: Headers): number | undefined {
  const value = (headers.get("Retry-After") ?? headers.get("X-Retry-After"))?.trim();
  if (value === undefined) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * Poll per RFC 8628 Section 3.5: wait on pending, add 5s on slow_down.
 * Service rate limits (429) are also handled like slow_down: wait at least Retry-After if present, otherwise add 5s; stop polling once expired.
 */
async function pollToken(
  service: URL,
  code: DeviceCode,
  signal?: AbortSignal,
): Promise<{ kind: "token"; token: string } | { kind: "denied" } | { kind: "expired" }> {
  let interval = code.interval * 1000;
  /** Minimum wait requested on service rate limit, applied only to the next poll. */
  let retryAfter = 0;
  const expiresAt = Date.now() + code.expires_in * 1000;
  for (;;) {
    const delay = Math.max(interval, retryAfter);
    retryAfter = 0;
    if (Date.now() + delay >= expiresAt) return { kind: "expired" };
    await wait(delay, signal);
    const response = await request(service, ACCOUNT_AUTH_PATH + "/device/token", {
      body: JSON.stringify({
        grant_type: DEVICE_GRANT_TYPE,
        device_code: code.device_code,
        client_id: DEVICE_CLIENT_ID,
      }),
      signal,
    });
    const body = await readJson(response);
    if (response.ok) {
      const token = deviceTokenSchema.safeParse(body);
      if (!token.success) throw new LoginServiceError("Unexpected device token.");
      return { kind: "token", token: token.data.access_token };
    }
    if (response.status === 429) {
      const requested = retryAfterMs(response.headers);
      if (requested === undefined) interval += 5000;
      else retryAfter = requested;
      continue;
    }
    const error = deviceTokenErrorSchema.safeParse(body);
    switch (error.success ? error.data.error : undefined) {
      case "authorization_pending":
        continue;
      case "slow_down":
        interval += 5000;
        continue;
      case "access_denied":
        return { kind: "denied" };
      case "expired_token":
        return { kind: "expired" };
      default:
        throw new LoginServiceError("Device login failed.");
    }
  }
}

async function signOut(service: URL, bearer: string) {
  try {
    await request(service, ACCOUNT_AUTH_PATH + "/sign-out", {
      bearer,
      body: "{}",
    });
  } catch {
    // The temporary session expires even if the final sign-out request fails.
  }
}

export async function withDeviceSession<T>(
  service: URL,
  { onCode, signal }: DeviceConfirmation,
  run: (bearer: string) => Promise<T>,
): Promise<T | { kind: "denied" } | { kind: "expired" }> {
  const code = await requestCode(service, signal);
  onCode(code);
  const polled = await pollToken(service, code, signal);
  if (polled.kind !== "token") return polled;
  const { token } = polled;
  try {
    return await run(token);
  } finally {
    await signOut(service, token);
  }
}
