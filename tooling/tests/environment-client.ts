// Node-side client for a device accessing an Environment through Relay: shares the same E2E encrypted tunnel (`relay-tunnel`)
// as Web's relay-api, while letting tests directly control request path, body, and AccessSession to craft replay, wrong-aud,
// wrong-cnf, and other rejection scenarios.
import {
  openBrowserChannel,
  TunnelSocket,
  waitForTunnel,
} from "../../packages/relay-tunnel/src/index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface EnvironmentTarget {
  /** Relay origin from Service discovery: browser tunnels open there, never on the API origin (ADR-0040). */
  relay: URL;
  webOrigin: string;
  environmentId: string;
  /** Environment public key (raw public key base64url registered in EnvironmentLink), used to verify the Environment's greeting signature. */
  pin: string;
  /** Account JWT (`GET /api/auth/token`), checked by Relay to permit the browser tunnel. */
  accountToken: string;
}

export interface EnvironmentReply {
  status: number;
  /** AccessSession issued by the Environment in the encrypted response header; null clears it, undefined means unchanged. */
  session: string | null | undefined;
  body: unknown;
}

/** Sends a single tunnel request (one WebSocket per request) and reads the full response. */
export async function environmentRequest(
  target: EnvironmentTarget,
  path: string,
  body: unknown = {},
  session: string | null = null,
): Promise<EnvironmentReply> {
  const url = new URL(`/v1/environments/${target.environmentId}/browser`, target.relay);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, {
    protocols: ["sigo-v1", target.accountToken],
    headers: { Origin: target.webOrigin },
  } as unknown as string[]);
  const signal = AbortSignal.timeout(15_000);
  const tunnel = new TunnelSocket(socket, signal);
  try {
    await waitForTunnel(socket, signal);
    const payload = encoder.encode(JSON.stringify({ path, body: JSON.stringify(body), session }));
    const channel = await openBrowserChannel(
      target.environmentId,
      target.pin,
      await tunnel.read(signal),
      payload,
    );
    await tunnel.send(channel.encrypted, signal);
    const head = await channel.decrypt(await tunnel.read(signal));
    if (head[0] !== 1) throw new Error("Missing response head.");
    const { status, session: next } = JSON.parse(decoder.decode(head.subarray(1))) as {
      status: number;
      session?: string | null;
    };
    const chunks: Uint8Array[] = [];
    while (true) {
      const frame = await channel.decrypt(await tunnel.read(signal));
      if (frame[0] === 2) chunks.push(frame.subarray(1));
      else if (frame[0] === 3) break;
    }
    const text = decoder.decode(Buffer.concat(chunks));
    return { status, session: next, body: text ? (JSON.parse(text) as unknown) : undefined };
  } finally {
    tunnel.close();
  }
}

/**
 * Opens a tunnel stream (NDJSON): returns the status code and parsed JSON lines. `close` closes the tunnel;
 * `lines` finishes cleanly when the Environment ends the stream.
 */
export async function environmentStream(
  target: EnvironmentTarget,
  path: string,
  body: unknown = {},
  session: string | null = null,
): Promise<{ status: number; lines: AsyncGenerator; close(): void }> {
  const url = new URL(`/v1/environments/${target.environmentId}/browser`, target.relay);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, {
    protocols: ["sigo-v1", target.accountToken],
    headers: { Origin: target.webOrigin },
  } as unknown as string[]);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
  const tunnel = new TunnelSocket(socket, signal);
  await waitForTunnel(socket, signal);
  const payload = encoder.encode(JSON.stringify({ path, body: JSON.stringify(body), session }));
  const channel = await openBrowserChannel(
    target.environmentId,
    target.pin,
    await tunnel.read(signal),
    payload,
  );
  await tunnel.send(channel.encrypted, signal);
  const head = await channel.decrypt(await tunnel.read(signal));
  if (head[0] !== 1) throw new Error("Missing response head.");
  const { status } = JSON.parse(decoder.decode(head.subarray(1))) as { status: number };
  async function* lines() {
    let pending = "";
    try {
      while (true) {
        const frame = await channel.decrypt(await tunnel.read(signal));
        if (frame[0] === 3) break;
        if (frame[0] !== 2) continue;
        pending += decoder.decode(frame.subarray(1), { stream: true });
        for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
          yield JSON.parse(pending.slice(0, end)) as unknown;
          pending = pending.slice(end + 1);
        }
      }
    } finally {
      tunnel.close();
    }
  }
  return {
    status,
    lines: lines(),
    close() {
      controller.abort();
      tunnel.close();
    },
  };
}

/**
 * Sends a single tunnel request and wraps the reply in a Web `Response` (streaming body): used as the Relay transport for
 * workbench API contract tests, matching the reply shape of the desktop protocol and loopback. `session` is the AccessSession
 * issued by the Environment in the encrypted response header (same semantics as `environmentRequest`).
 * Cancelling the response body or aborting `signal` closes the tunnel.
 */
export async function environmentFetch(
  target: EnvironmentTarget,
  path: string,
  body: string,
  session: string | null,
  signal: AbortSignal,
): Promise<{ response: Response; session: string | null | undefined }> {
  const url = new URL(`/v1/environments/${target.environmentId}/browser`, target.relay);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, {
    protocols: ["sigo-v1", target.accountToken],
    headers: { Origin: target.webOrigin },
  } as unknown as string[]);
  const closed = new AbortController();
  const open = AbortSignal.any([signal, closed.signal]);
  const tunnel = new TunnelSocket(socket, open);
  try {
    await waitForTunnel(socket, open);
    const payload = encoder.encode(JSON.stringify({ path, body, session }));
    const channel = await openBrowserChannel(
      target.environmentId,
      target.pin,
      await tunnel.read(open),
      payload,
    );
    await tunnel.send(channel.encrypted, open);
    const head = await channel.decrypt(await tunnel.read(open));
    if (head[0] !== 1) throw new Error("Missing response head.");
    const parsed = JSON.parse(decoder.decode(head.subarray(1))) as {
      status: number;
      contentType?: string;
      session?: string | null;
    };
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          while (true) {
            const frame = await channel.decrypt(await tunnel.read(open));
            if (frame[0] === 3) {
              tunnel.close();
              controller.close();
              return;
            }
            if (frame[0] === 2) {
              controller.enqueue(frame.slice(1));
              return;
            }
          }
        } catch (error) {
          tunnel.close();
          controller.error(error);
        }
      },
      cancel() {
        closed.abort();
        tunnel.close();
      },
    });
    const empty = parsed.status === 204 || parsed.status === 205 || parsed.status === 304;
    if (empty) tunnel.close();
    return {
      response: new Response(empty ? null : stream, {
        status: parsed.status,
        headers: { "Content-Type": parsed.contentType ?? "application/json" },
      }),
      session: parsed.session,
    };
  } catch (error) {
    tunnel.close();
    throw error;
  }
}

/** Device: non-exportable P-256 signing key, matching the device key in browser IndexedDB. */
export async function createDevice() {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const key = { kty: "EC" as const, crv: "P-256" as const, x: jwk.x ?? "", y: jwk.y ?? "" };
  return {
    key,
    /** Signs an arbitrary message with the device private key (P1363), for clients that assemble proofs manually (e.g. QR flow). */
    async sign(message: Uint8Array) {
      return new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          keys.privateKey,
          new Uint8Array(message),
        ),
      );
    },
    /** Device proof: signs `Sigo device proof v1\n<purpose>\n<challenge>` (P1363). */
    async prove(purpose: string, challenge: string) {
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        keys.privateKey,
        encoder.encode(`Sigo device proof v1\n${purpose}\n${challenge}`),
      );
      return { challenge, key, signature: Buffer.from(signature).toString("base64url") };
    },
  };
}
export type TestDevice = Awaited<ReturnType<typeof createDevice>>;

/** Fetches a challenge and signs it to produce a device proof for a given purpose. */
export async function proveDevice(
  target: EnvironmentTarget,
  device: TestDevice,
  purpose: string,
  session: string | null = null,
) {
  const reply = await environmentRequest(target, "/api/challenge", { purpose }, session);
  const { challenge } = reply.body as { challenge: string };
  if (reply.status !== 200) throw new Error(`challenge ${reply.status}`);
  return device.prove(purpose, challenge);
}

/**
 * One-time nonce and its commitment generated by the device after pinning the Environment public key (`pin`) and before
 * fetching the grant challenge (written directly to the SIGO-35 / ADR-0002 spec without calling production code):
 * commitment = base64url(SHA-256(`Sigo verification commitment v1\n<device public key x>\n<device public key y>\n<nonce>`)).
 * The commitment is sent to the Environment with the challenge request, and the nonce is revealed at `/api/grant`;
 * swapping either the device key or the nonce after the challenge is issued fails to match the commitment.
 */
export async function commitGrant(device: TestDevice, nonce = randomToken()) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`Sigo verification commitment v1\n${device.key.x}\n${device.key.y}\n${nonce}`),
  );
  return { nonce, commitment: Buffer.from(digest).toString("base64url") };
}
export type GrantCommitment = Awaited<ReturnType<typeof commitGrant>>;

export function randomToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** Fetches a grant challenge with a commitment and signs it; present the returned proof together with `nonce` to `/api/grant`. */
export async function proveGrant(
  target: EnvironmentTarget,
  device: TestDevice,
  handshake?: GrantCommitment,
) {
  const { nonce, commitment } = handshake ?? (await commitGrant(device));
  const reply = await environmentRequest(target, "/api/challenge", {
    purpose: "grant",
    commitment,
  });
  if (reply.status !== 200) throw new Error(`challenge ${reply.status}`);
  const { challenge } = reply.body as { challenge: string };
  return { ...(await device.prove("grant", challenge)), nonce };
}

/**
 * Independently computes the verification code on the device side (written directly to the SIGO-35 / ADR-0002 spec without calling production code):
 * first 40 bits of SHA-256(`Sigo verification code v1\n<Environment public key>\n<device public key x>\n<device public key y>\n<grant challenge>\n<nonce>`),
 * mapped 5 bits at a time to `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` in a 4-4 group.
 */
export async function verificationCode(
  pin: string,
  key: TestDevice["key"],
  challenge: string,
  nonce: string,
) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(
        `Sigo verification code v1\n${pin}\n${key.x}\n${key.y}\n${challenge}\n${nonce}`,
      ),
    ),
  );
  let bits = 0n;
  for (const byte of digest.subarray(0, 5)) bits = (bits << 8n) | BigInt(byte);
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code = "";
  for (let shift = 35n; shift >= 0n; shift -= 5n) code += alphabet[Number((bits >> shift) & 31n)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
