import {
  challengeResponseSchema,
  DEVICE_ACCESS_PATHS,
  proofMessage,
  type DeviceProof,
  type ProofPurpose,
} from "@sigo/access/contract";
import { DESKTOP_WORKBENCH_ORIGIN } from "@sigo/accounts/contract";
import { requestThroughRelay, type RelayTunnelTarget } from "@sigo/relay/client";
import { WebSocket } from "ws";

import type { RemoteComputerError } from "./remote-computer-contract.ts";

export class RemoteComputerFailure extends Error {
  readonly code: RemoteComputerError;
  constructor(code: RemoteComputerError) {
    super(code);
    this.code = code;
  }
}

export interface ComputerIdentity {
  publicKey: string;
  signingKey: CryptoKey;
}

export type ComputerSession =
  | { session: string }
  | { session: string; code: string; expiresAt: number };

export type PeerReply = { status: number; session?: string | null; body: unknown };

export interface PeerOptions {
  target: Omit<RelayTunnelTarget, "openSocket">;
  identity: ComputerIdentity;
  signal: AbortSignal;
  lifetime: AbortSignal;
  assertCurrent: () => void;
}

function publicDeviceKey(publicKey: string): DeviceProof["key"] {
  const raw = Buffer.from(publicKey, "base64url");
  if (raw.length !== 65 || raw[0] !== 4) throw new Error("Invalid Environment public key.");
  return {
    kty: "EC",
    crv: "P-256",
    x: raw.subarray(1, 33).toString("base64url"),
    y: raw.subarray(33).toString("base64url"),
  };
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

/**
 * Relay transport and Access proof plumbing shared by every Remote computer call:
 * one authenticated request/reply path, a 1 MiB reply cap, and device-proof signing.
 */
export class RemoteComputerTransport {
  readonly #options: PeerOptions;
  readonly #target: RelayTunnelTarget;

  constructor(options: PeerOptions) {
    this.#options = options;
    this.#target = {
      ...options.target,
      // The Relay already accepts this native transport origin. Account JWT and Access proof authenticate each request.
      openSocket: (url, protocols) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ws matches the events and frames used by the Relay with different DOM overloads.
        new WebSocket(url, protocols, {
          origin: DESKTOP_WORKBENCH_ORIGIN,
        }) as unknown as globalThis.WebSocket,
    };
  }

  protected get options(): PeerOptions {
    return this.#options;
  }

  protected get target(): RelayTunnelTarget {
    return this.#target;
  }

  protected withOptions(patch: Partial<PeerOptions>): PeerOptions {
    return { ...this.#options, ...patch };
  }

  protected async request(
    path: string,
    body: object,
    session: string | null,
    onDispatch?: () => void,
  ): Promise<PeerReply> {
    const { signal, assertCurrent } = this.#options;
    signal.throwIfAborted();
    assertCurrent();
    const response = await requestThroughRelay(
      this.#target,
      { path, body: JSON.stringify(body), session },
      signal,
      () => {
        assertCurrent();
        onDispatch?.();
      },
    );
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > 1024 * 1024) throw new Error("Computer reply is too large.");
        chunks.push(chunk);
      }
      assertCurrent();
      return {
        status: response.head.status,
        ...(response.head.session !== undefined && { session: response.head.session }),
        body: size ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown) : undefined,
      };
    } finally {
      response.close();
    }
  }

  protected async proof(
    purpose: ProofPurpose,
    session: string | null,
    commitment?: string,
  ): Promise<{ challenge: string; key: DeviceProof["key"]; signature: string } | undefined> {
    const issued = await this.request(
      DEVICE_ACCESS_PATHS.challenge,
      { purpose, ...(commitment && { commitment }) },
      session,
    );
    if (issued.status === 401) return undefined;
    if (issued.status !== 200) throw new Error("Computer proof challenge was refused.");
    const { challenge } = challengeResponseSchema.parse(issued.body);
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.#options.identity.signingKey,
      new TextEncoder().encode(proofMessage(purpose, challenge)),
    );
    return {
      challenge,
      key: publicDeviceKey(this.#options.identity.publicKey),
      signature: Buffer.from(signature).toString("base64url"),
    };
  }
}
