import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from "@hpke/core";

import { MAX_TUNNEL_FRAME } from "./limits.ts";

const suite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes128Gcm(),
});

const encoder = new TextEncoder();
const signatureAlgorithm = { name: "ECDSA", hash: "SHA-256" };
const pointLength = 65;
const signatureLength = 64;
const tagLength = 16;
const responseContext = encoder.encode("Sigo relay v1 response");
// Subsequent requests on the tunnel (SIGO-189, uplink on the remote host channel): separate key and counter from the response direction.
const followUpContext = encoder.encode("Sigo relay v1 follow-up");
export const MAX_RESPONSE_CHUNK: number = MAX_TUNNEL_FRAME - tagLength - 1;

export function joinBytes(first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(first.length + second.length);
  result.set(first);
  result.set(second, first.length);
  return result;
}

function tunnelInfo(environmentId: string, ephemeral: Uint8Array) {
  return joinBytes(encoder.encode(`Sigo relay v1 environment ${environmentId}\0`), ephemeral);
}

export function encodeEnvironmentKey(key: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(key)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function openBrowserChannel(
  environmentId: string,
  encodedKey: string,
  greeting: Uint8Array<ArrayBuffer>,
  request: Uint8Array<ArrayBuffer>,
): Promise<{
  encrypted: Uint8Array<ArrayBuffer>;
  decrypt: (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array<ArrayBuffer>>;
  /** Encrypt subsequent requests on the same tunnel (in order; Host daemon decrypts with `open`). */
  seal: (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array<ArrayBuffer>>;
}> {
  if (greeting.length !== pointLength + signatureLength)
    throw new Error("Invalid environment greeting.");
  const pinned = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(encodedKey.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
      char.charCodeAt(0),
    ),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const ephemeral = greeting.slice(0, pointLength);
  const info = tunnelInfo(environmentId, ephemeral);
  if (!(await crypto.subtle.verify(signatureAlgorithm, pinned, greeting.slice(pointLength), info)))
    throw new Error("Could not verify the environment identity.");
  const context = await suite.createSenderContext({
    recipientPublicKey: await suite.kem.deserializePublicKey(ephemeral),
    info,
  });
  return {
    encrypted: joinBytes(new Uint8Array(context.enc), new Uint8Array(await context.seal(request))),
    decrypt: await responseCipher("decrypt", await context.export(responseContext, 16)),
    seal: await responseCipher("encrypt", await context.export(followUpContext, 16)),
  };
}

export async function openHostDaemonChannel(
  environmentId: string,
  signingKey: CryptoKey,
): Promise<{
  greeting: Uint8Array<ArrayBuffer>;
  accept(encrypted: Uint8Array<ArrayBuffer>): Promise<{
    request: Uint8Array<ArrayBuffer>;
    encrypt: (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array<ArrayBuffer>>;
    /** Decrypt subsequent browser requests on the same tunnel (in order). */
    open: (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array<ArrayBuffer>>;
  }>;
}> {
  const ephemeral = await suite.kem.generateKeyPair();
  const point = new Uint8Array(await suite.kem.serializePublicKey(ephemeral.publicKey));
  const info = tunnelInfo(environmentId, point);
  const signature = new Uint8Array(await crypto.subtle.sign(signatureAlgorithm, signingKey, info));
  return {
    greeting: joinBytes(point, signature),
    async accept(encrypted: Uint8Array<ArrayBuffer>) {
      if (encrypted.length < pointLength + tagLength) throw new Error("Invalid tunnel request.");
      const context = await suite.createRecipientContext({
        recipientKey: ephemeral,
        enc: encrypted.slice(0, pointLength),
        info,
      });
      return {
        request: new Uint8Array(await context.open(encrypted.slice(pointLength))),
        encrypt: await responseCipher("encrypt", await context.export(responseContext, 16)),
        open: await responseCipher("decrypt", await context.export(followUpContext, 16)),
      };
    },
  };
}

// Derive a separate response key from the HPKE exporter per request (and another for follow-up requests). Sequence counters also verify frame order.
async function responseCipher(operation: "encrypt" | "decrypt", material: ArrayBuffer) {
  const key = await crypto.subtle.importKey("raw", material, "AES-GCM", false, [operation]);
  let sequence = 0n;
  return async (data: Uint8Array<ArrayBuffer>) => {
    if (sequence === 2n ** 64n) throw new Error("Tunnel sequence exhausted.");
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, sequence++);
    return new Uint8Array(await crypto.subtle[operation]({ name: "AES-GCM", iv }, key, data));
  };
}
