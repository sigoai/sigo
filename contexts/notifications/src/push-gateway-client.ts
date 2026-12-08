import { createHash } from "node:crypto";

import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";

import { pushGatewayErrorSchema, type PushGatewayError } from "./contract.ts";

/** Environment-side requirements for calling the push gateway: environment identity, currently linked service, and environment private-key signing. */
export interface PushGatewayConfig {
  environmentId: string;
  /** Currently linked account service; undefined when unlinked (or detached), in which case pushes go directly to Expo. */
  service(): URL | undefined;
  /** Sign with the environment private key (ECDSA P-256, SHA-256) and return base64url of the P1363 signature. */
  sign(message: string): Promise<string>;
}

export type GatewayReply =
  | { kind: "ok"; body: unknown }
  /** Service lacks gateway routes (older service during transition): fall back to calling Expo directly. */
  | { kind: "unsupported" }
  | { kind: "error"; status: number; error: PushGatewayError["error"] | undefined };

/** How long to wait before retrying after a service is marked unsupported. */
const UNSUPPORTED_RETRY_MS = 60 * 60 * 1000;
const GATEWAY_TIMEOUT_MS = 5000;

/** Send environment-signed requests to the service push gateway. */
export class PushGatewayClient {
  readonly #config: PushGatewayConfig;
  /** Service origins without gateway support -> timestamp until which we skip retrying. */
  readonly #unsupported = new Map<string, number>();

  constructor(config: PushGatewayConfig) {
    this.#config = config;
  }

  get environmentId(): string {
    return this.#config.environmentId;
  }

  /** Gateway service to use right now; undefined when unlinked or when the service lacks gateway support. */
  service(): URL | undefined {
    const service = this.#config.service();
    if (!service) return;
    return this.supports(service) ? service : undefined;
  }

  async request(
    service: URL,
    method: "PUT" | "DELETE" | "POST",
    path: string,
    body: object | undefined,
    signal: AbortSignal,
  ): Promise<GatewayReply> {
    const text = body === undefined ? "" : JSON.stringify(body);
    const timestamp = Date.now();
    const signature = await this.#config.sign(
      environmentRequestMessage({
        method,
        path,
        timestamp,
        bodyDigest: createHash("sha256").update(text).digest("base64url"),
      }),
    );
    return this.#send(
      service,
      method,
      path,
      text,
      {
        Authorization: `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${signature}`,
      },
      signal,
    );
  }

  /**
   * Send a push-credential request to the (official) gateway (SIGO-83): no signature needed, as the credential itself is authorization.
   * If the gateway lacks credential routes (older version), mark unsupported for an hour just like {@link request}.
   */
  async credentialRequest(
    gateway: URL,
    credential: string,
    method: "PUT" | "DELETE" | "POST",
    path: string,
    body: object | undefined,
    signal: AbortSignal,
  ): Promise<GatewayReply> {
    const text = body === undefined ? "" : JSON.stringify(body);
    return this.#send(
      gateway,
      method,
      path,
      text,
      { Authorization: `Bearer ${credential}` },
      signal,
    );
  }

  /** Whether this gateway can be used right now: false if marked unsupported within the last hour. */
  supports(gateway: URL): boolean {
    const until = this.#unsupported.get(gateway.origin);
    return until === undefined || until <= Date.now();
  }

  async #send(
    service: URL,
    method: "PUT" | "DELETE" | "POST",
    path: string,
    text: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<GatewayReply> {
    const response = await fetch(new URL(path, service), {
      method,
      headers: { ...(text && { "Content-Type": "application/json" }), ...headers },
      ...(text && { body: text }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(GATEWAY_TIMEOUT_MS)]),
    });
    const reply: unknown = await response.json().catch(() => undefined);
    if (response.ok) return { kind: "ok", body: reply };
    const error = pushGatewayErrorSchema.safeParse(reply);
    if (response.status === 404 && !error.success) {
      this.#unsupported.set(service.origin, Date.now() + UNSUPPORTED_RETRY_MS);
      return { kind: "unsupported" };
    }
    return { kind: "error", status: response.status, error: error.data?.error };
  }
}
