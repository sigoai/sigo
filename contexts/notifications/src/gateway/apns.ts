import type { ApnsEnvironment } from "../contract.ts";
import { base64url } from "./base64url.ts";

// Direct APNs client (token auth, .p8): Live Activity pushes require token-authenticated connections and cannot go through Expo Push.
// Uses only WebCrypto and fetch so it runs inside a Worker. APNs requires HTTP/2: production Workers upgrade outbound calls via Cloudflare;
// local workerd only speaks HTTP/1.1, so local verification points `origin` at a local forwarder.

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  /** Raw PEM text of the .p8 key (PKCS#8 P-256 private key). */
  privateKey: string;
  /** App bundle ID; the Live Activity topic is `<bundle>.push-type.liveactivity`. */
  bundleId: string;
  /** For local verification and tests only: override the APNs host (must be http://127.0.0.1). */
  origin?: string | undefined;
}

export interface ApnsRequest {
  environment: ApnsEnvironment;
  token: string;
  priority: 5 | 10;
  payload: object;
}

export type ApnsResult =
  | { ok: true }
  /** Token is invalid (410 or 400 BadDeviceToken): stop using it. */
  | { ok: false; gone: boolean; status: number; reason: string | undefined };

const HOSTS: Record<ApnsEnvironment, string> = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};
/** Apple requires reusing provider tokens for 20-60 minutes and invalidates them after 1 hour. */
const TOKEN_REUSE_MS = 40 * 60 * 1000;
const APNS_TIMEOUT_MS = 10_000;

function pkcs8(pem: string) {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
}

/** Validate local origin override: allow only loopback http; production always uses Apple's hosts. */
function readOrigin(origin: string | undefined) {
  if (origin === undefined) return;
  const url = new URL(origin);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1")
    throw new Error("Invalid APNs origin.");
  return url.origin;
}

export class ApnsClient {
  readonly #config: ApnsConfig;
  readonly #origin: string | undefined;
  #key: ReturnType<typeof crypto.subtle.importKey> | undefined;
  #token: { value: string; issuedAt: number } | undefined;

  constructor(config: ApnsConfig) {
    this.#config = config;
    this.#origin = readOrigin(config.origin);
  }

  get liveActivityTopic(): string {
    return `${this.#config.bundleId}.push-type.liveactivity`;
  }

  async #providerToken(now: number) {
    if (this.#token && now - this.#token.issuedAt < TOKEN_REUSE_MS) return this.#token.value;
    this.#key ??= crypto.subtle.importKey(
      "pkcs8",
      pkcs8(this.#config.privateKey),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const header = base64url(JSON.stringify({ alg: "ES256", kid: this.#config.keyId }));
    const claims = base64url(
      JSON.stringify({ iss: this.#config.teamId, iat: Math.floor(now / 1000) }),
    );
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      await this.#key,
      new TextEncoder().encode(`${header}.${claims}`),
    );
    const value = `${header}.${claims}.${base64url(new Uint8Array(signature))}`;
    this.#token = { value, issuedAt: now };
    return value;
  }

  /** Send one `liveactivity` push. Network errors throw so the caller can retry later. */
  async sendLiveActivity(request: ApnsRequest, now: number = Date.now()): Promise<ApnsResult> {
    const origin = this.#origin ?? HOSTS[request.environment];
    const response = await fetch(`${origin}/3/device/${request.token}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${await this.#providerToken(now)}`,
        "apns-push-type": "liveactivity",
        "apns-topic": this.liveActivityTopic,
        "apns-priority": String(request.priority),
        "content-type": "application/json",
        // Local forwarder selects sandbox / production host from this header; APNs ignores unknown headers.
        ...(this.#origin && { "x-sigo-apns-environment": request.environment }),
      },
      body: JSON.stringify(request.payload),
      redirect: "manual",
      signal: AbortSignal.timeout(APNS_TIMEOUT_MS),
    });
    if (response.ok) {
      await response.body?.cancel();
      return { ok: true };
    }
    const reason = await response
      .json()
      .then((body: unknown) =>
        typeof body === "object" && body && "reason" in body && typeof body.reason === "string"
          ? body.reason
          : undefined,
      )
      .catch(() => undefined);
    // 403 ExpiredProviderToken / InvalidProviderToken: re-sign on the next call.
    if (response.status === 403) this.#token = undefined;
    return {
      ok: false,
      gone:
        response.status === 410 ||
        (response.status === 400 &&
          (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic")),
      status: response.status,
      reason,
    };
  }
}
